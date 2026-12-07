import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {canonical,digest} from '../core/canonical.js';
import {Fault,integer,isoTime,ref,requireValue} from '../core/input.js';
import {command,commands} from '../business/commands.js';
import type {Actor,Event,State} from '../business/model.js';
import type {JournalLine} from '../report/timeline.js';
import {empty,replay} from './state.js';

const genesis='0'.repeat(64);
const schema=`
  CREATE TABLE IF NOT EXISTS journal (
    sequence INTEGER PRIMARY KEY CHECK (sequence > 0),
    actor TEXT NOT NULL,
    request_key TEXT NOT NULL,
    request_digest TEXT NOT NULL,
    registered_at TEXT NOT NULL,
    payload TEXT NOT NULL,
    previous_hash TEXT NOT NULL,
    record_hash TEXT NOT NULL UNIQUE,
    UNIQUE (actor, request_key)
  ) STRICT;
`;
interface RecordRow {
  sequence:number;
  actor:string;
  request_key:string;
  request_digest:string;
  registered_at:string;
  payload:string;
  previous_hash:string;
  record_hash:string;
}
type Body=Omit<RecordRow,'record_hash'>;

function fingerprint(row:Body){
  return digest({
    sequence:row.sequence,
    actor:row.actor,
    request:row.request_key,
    requestDigest:row.request_digest,
    at:row.registered_at,
    payload:row.payload,
    previous:row.previous_hash
  });
}
function events(row:RecordRow){
  const value:unknown=JSON.parse(row.payload);
  requireValue(Array.isArray(value)&&value.length>0,'journal-payload','空事务或无效事务',500);
  return value as Event[];
}

function receipt(row:RecordRow,repeated:boolean){
  return {
    sequence:row.sequence,
    at:row.registered_at,
    hash:row.record_hash,
    eventTypes:events(row).map(x=>x.type),
    repeated
  };
}

function createDatabase(file:string){
  const path=file===':memory:'?file:resolve(file);
  if (path!==':memory:') mkdirSync(dirname(path),{recursive:true,mode:0o700});
  const db=new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=3000');
    if (path!==':memory:') db.exec('PRAGMA journal_mode=WAL');
    db.exec('PRAGMA synchronous=FULL');
    db.exec(schema);
    return db;
  } catch (error){
    db.close();
    throw error;
  }
}

export class Journal {
  private readonly db:DatabaseSync;
  private readonly state=empty();
  private sequence=0;
  private readonly history:JournalLine[]=[];
  private lastHash=genesis;
  private broken=false;

  constructor(file:string,private readonly clock:()=>string=()=>new Date().toISOString()){
    this.db=createDatabase(file);
    try {
      this.sync();
    } catch(error){
      this.db.close();
      throw error;
    }
  }

  private add(row:RecordRow){
    requireValue(!this.broken,'journal-broken','事件日志无法继续读取',500);
    requireValue(row.sequence===this.sequence+1&&row.previous_hash===this.lastHash,
      'journal-order','事件日志有缺项或顺序异常',500);
    requireValue(fingerprint(row)===row.record_hash,'journal-hash','事件日志摘要不匹配',500);
    isoTime(row.registered_at);
    const items=events(row);
    for (const event of items) replay(this.state,event,row.actor);
    this.history.push({
      sequence:row.sequence,
      at:row.registered_at,
      actor:row.actor,
      hash:row.record_hash,
      events:items
    });
    this.sequence=row.sequence;
    this.lastHash=row.record_hash;
  }

  private sync(){
    requireValue(!this.broken,'journal-broken','事件日志无法继续读取',500);
    try {
      const records=this.db.prepare('SELECT * FROM journal WHERE sequence>? ORDER BY sequence')
        .iterate(this.sequence);
      for (const record of records) this.add(record as unknown as RecordRow);
    } catch(error){
      this.broken=true;
      throw error;
    }
  }

  read<T>(query:(state:State,version:number,history:JournalLine[])=>T){
    this.sync();
    return query(this.state,this.sequence,this.history);
  }

  commit(actor:Actor,requestKey:unknown,expected:unknown,envelope:unknown){
    const key=ref(requestKey,'请求编号');
    const version=expected===undefined?null:integer(expected,0,Number.MAX_SAFE_INTEGER,'比较版本');
    const action=command(envelope);
    const requestDigest=digest({actor,action,version});
    let locked=false;
    let stored:RecordRow;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      locked=true;
      this.sync();
      const old=this.db.prepare('SELECT * FROM journal WHERE actor=? AND request_key=?')
        .get(actor.id,key) as unknown as RecordRow|undefined;
      if (old){
        requireValue(old.request_digest===requestDigest,'idempotency-conflict',
          '相同请求编号对应不同的业务内容',409);
        this.db.exec('COMMIT');
        return receipt(old,true);
      }
      requireValue(version===null||version===this.sequence,'version-conflict','台账版本已变化',409);
      const at=isoTime(this.clock());
      const changes=commands[action.name](this.state,{actor,at},action.body);
      const record:Body={
        sequence:this.sequence+1,actor:actor.id,request_key:key,request_digest:requestDigest,
        registered_at:at,payload:canonical(changes),previous_hash:this.lastHash
      };
      stored={...record,record_hash:fingerprint(record)};
      this.db.prepare(`INSERT INTO journal
        (sequence,actor,request_key,request_digest,registered_at,payload,previous_hash,record_hash)
        VALUES (?,?,?,?,?,?,?,?)`).run(stored.sequence,stored.actor,stored.request_key,stored.request_digest,
        stored.registered_at,stored.payload,stored.previous_hash,stored.record_hash);
      this.db.exec('COMMIT');
    } catch(error){
      if (locked){
        try { this.db.exec('ROLLBACK'); } catch { this.broken=true; }
      }
      if (error instanceof Error&&'errcode' in error&&(error.errcode===5||error.errcode===6)){
        throw new Fault('database-busy','台账正在写入，请用相同编号重试',503);
      }
      throw error;
    }
    try { this.add(stored); } catch(error) { this.broken=true; throw error; }
    return receipt(stored,false);
  }

  close(){
    this.db.close();
  }
}
