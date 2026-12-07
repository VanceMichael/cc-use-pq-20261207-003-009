import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Journal} from '../src/journal/storage.js';
import {actors,firstDate,hold,office,published,request,setup,station} from './helpers.js';
import {supplyBalance} from '../src/business/supply.js';

test('相同调用可重放，换负载或给出陈旧版本应拒绝',()=>{
  const db=office();
  try {
    const first=db.write('admin','add-station',station,'stable',0);
    assert.equal(first.sequence,1);
    assert.equal(first.repeated,false);
    assert.deepEqual(first.eventTypes,['station-added']);
    const again=db.write('admin','add-station',station,'stable',0);
    assert.equal(again.sequence,first.sequence);
    assert.equal(again.hash,first.hash);
    assert.equal(again.repeated,true);
    assert.throws(()=>db.write('admin','add-station',{...station,id:'other'},'stable',0),/相同请求编号/);
    assert.throws(()=>db.write('admin','add-station',{...station,id:'other'},'new-key',0),/版本已变化/);
    assert.equal(db.journal.read((state,version)=>[state.stations.size,version]).join(','),'1,1');
    assert.equal(db.write('admin','add-station',{...station,id:'other'},'new-key',1).sequence,2);
  } finally {db.journal.close();}
});

test('两个写入连接同一数据库，第二个读到已消耗额度',()=>{
  const directory=mkdtempSync(join(tmpdir(),'fuel-ledger-'));
  const path=join(directory,'journal.sqlite');
  const db=office(path);
  let other:Journal|undefined;
  try {
    setup(db);
    published(db);
    db.write('buyer','place-demand',request);
    other=new Journal(path,()=>firstDate);
    const opened=other.read((_state,version)=>version);
    const first=db.write('planner','reserve-allocation',hold);
    const before=other.read(state=>supplyBalance(state,'lot'));
    assert.equal(opened+1,first.sequence);
    assert.equal(before.freeKg,250);
    assert.throws(()=>other!.commit(actors.planner,'second',undefined,{name:'reserve-allocation',
      body:{...hold,id:'new',items:[{batch:'lot',kg:260}]}}),/当前未分配量/);
    const receipt=other.commit(actors.planner,'second',undefined,{name:'reserve-allocation',
      body:{...hold,id:'new',items:[{batch:'lot',kg:250}]}});
    assert.equal(receipt.sequence,first.sequence+1);
    assert.equal(db.journal.read(state=>supplyBalance(state,'lot')).freeKg,0);
    db.journal.close();
    const replay=new Journal(path,()=>firstDate);
    try {
      assert.equal(replay.read(state=>supplyBalance(state,'lot')).reservedKg,700);
      assert.equal(replay.read((_state,version)=>version),receipt.sequence);
    } finally {replay.close();}
  } finally {
    other?.close();
    rmSync(directory,{recursive:true,force:true});
  }
});

test('重启发现事件摘要改变，拒绝继续重放',()=>{
  const directory=mkdtempSync(join(tmpdir(),'fuel-proof-'));
  const path=join(directory,'journal.sqlite');
  try {
    const db=office(path);
    setup(db);
    db.journal.close();
    const direct=new DatabaseSync(path);
    direct.prepare('UPDATE journal SET request_digest=? WHERE sequence=1').run('different');
    direct.close();
    assert.throws(()=>new Journal(path),/摘要不匹配/);
  } finally {rmSync(directory,{recursive:true,force:true});}
});
