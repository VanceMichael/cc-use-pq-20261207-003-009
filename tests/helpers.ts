import {readFileSync} from 'node:fs';
import {Journal} from '../src/journal/storage.js';
import type {Command} from '../src/business/commands.js';
import type {Actor} from '../src/business/model.js';
import {actor} from '../src/business/directory.js';

const members=(JSON.parse(readFileSync('fixtures/operators.json','utf8')) as {accounts:Array<{actor:unknown;token:string}>}).accounts;
export const actors=Object.fromEntries(members.map(row=>{
  const user=actor(row.actor);
  return [user.id,user];
}));
export const tokens=Object.fromEntries(members.map(row=>[actor(row.actor).id,row.token]));
export const firstDate='2026-04-20T08:00:00.000Z';
export const closeDate='2026-05-04T08:00:00.000Z';

export function office(file=':memory:'){
  let today=firstDate;
  let next=0;
  const journal=new Journal(file,()=>today);
  const timezone=(when:string)=>{today=when;};
  const write=(who:string,name:Command,body:unknown,key?:string,expected?:number)=>
    journal.commit(actors[who],key??'req'+(++next),expected,{name,body});
  return {journal,write,timezone};
}
export type Office=ReturnType<typeof office>;

export const station={
  id:'east',
  name:'东汐机场示例站',
  opened:'2026-01-01',
  currency:'CNY'
};
export const agreement={
  id:'contract',
  customer:'cargo',
  station:'east',
  validFrom:'2026-04-01',
  validThrough:'2026-06-30',
  pathways:['waste-oil'],
  purpose:'freight-program',
  maxKilograms:900,
  maxIntensity:250,
  centsPerKilogram:87
};
export const request={
  id:'need',
  agreement:'contract',
  station:'east',
  month:'2026-04',
  kg:700,
  memo:'货主环境权益'
};
export function setup(db:Office){
  db.write('admin','add-station',station);
  db.write('admin','add-agreement',agreement);
}
export function batch(id='lot',overrides={}){
  return {id,station:'east',supplier:'vendor',supplierLot:'ext-'+id,pathway:'waste-oil',
    sourceRef:'采购单 '+id,expectedKg:1000,month:'2026-04',...overrides};
}
export function intake(batch='lot',overrides={}){
  return {id:'int-'+batch,batch,day:'2026-04-12',acceptedKg:750,heldKg:120,ticket:'磅单 '+batch,...overrides};
}
export function certificate(batch='lot',overrides={}){
  return {id:'cert-'+batch,batch,issuer:'cooperative',externalId:'approval-'+batch,serial:'serial-'+batch,
    acceptedKg:700,intensity:190,method:'demo-method',evidence:'证明 '+batch,...overrides};
}
export function incoming(db:Office,id='lot',settings:{batch?:object;intake?:object;certificate?:object}={}){
  db.write('recv','instruct-batch',batch(id,settings.batch));
  db.write('recv','record-intake',intake(id,settings.intake));
  db.write('recv','file-certificate',certificate(id,settings.certificate));
}
export function published(db:Office,id='lot',settings:{batch?:object;intake?:object;certificate?:object}={}){
  incoming(db,id,settings);
  db.write('review','check-certificate',{certificate:'cert-'+id,outcome:'approve',note:'对应合成磅单与证明'});
  db.write('recv','release-batch',{batch:id});
}
export const hold={id:'hold',demand:'need',items:[{batch:'lot',kg:450}]};
export function reservation(db:Office){
  setup(db);
  published(db);
  db.write('buyer','place-demand',request);
  db.write('planner','reserve-allocation',hold);
}
export function issue(db:Office){
  return db.write('review','issue-claim',{id:'claim',allocation:'hold'});
}
export function foreign(role:Actor['role']='finance'):Actor{
  return {id:'west-user',role,station:'west',customer:null};
}
