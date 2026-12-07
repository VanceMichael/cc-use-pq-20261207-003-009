import {createHash,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {actor} from '../business/directory.js';
import type {Actor} from '../business/model.js';
import {distinct,fields,pattern,requireValue,vector} from '../core/input.js';

interface Account {
  tokenHash:Buffer;
  actor:Actor;
}

function digestToken(value:string){
  return createHash('sha256').update(value,'utf8').digest();
}

export function loadAccounts(path:string){
  return directory(JSON.parse(readFileSync(path,'utf8')));
}

export function directory(raw:unknown){
  const d=fields(raw,['accounts']);
  const accounts=distinct(vector(d.accounts,1,200,raw=>{
    const v=fields(raw,['actor','token']);
    const token=pattern(v.token,/^[A-Za-z0-9_-]{16,120}$/,'访问口令');
    return {actor:actor(v.actor),tokenHash:digestToken(token)};
  }),item=>item.actor.id);
  distinct(accounts,item=>item.tokenHash.toString('hex'));
  return new Accounts(accounts);
}

export class Accounts {
  constructor(private readonly values:Account[]){}

  authenticate(header:string|undefined){
    const match=/^Bearer ([A-Za-z0-9_-]{16,120})$/.exec(header??'');
    requireValue(match,'access','请提供已登记的访问口令',401);
    const token=digestToken(match[1]);
    let found:Actor|undefined;
    for (const entry of this.values){
      if (timingSafeEqual(token,entry.tokenHash)) found=entry.actor;
    }
    requireValue(found,'access','访问口令无效',401);
    return found;
  }
}
