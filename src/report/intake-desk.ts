import {ordered,present,sum} from '../core/input.js';
import {permissions,stationOf} from '../business/directory.js';
import {measures,supplyBalance} from '../business/supply.js';
import type {Actor,BatchEntry,State} from '../business/model.js';

type Stage='waiting-for-truck'|'only-held'|'waiting-for-certificate'|'waiting-for-review'|'rejected'|'waiting-for-release'|'released';
function stage(state:State,entry:BatchEntry):Stage{
  if (entry.releasedCertificate) return 'released';
  if (entry.certificate){
    const current=present(state.certificates,entry.certificate);
    if (!current.check) return 'waiting-for-review';
    return current.check.outcome==='approve'?'waiting-for-release':'rejected';
  }
  if (!entry.intakes.length) return 'waiting-for-truck';
  return measures(entry).accepted===0?'only-held':'waiting-for-certificate';
}
function certificateStatus(state:State,entry:BatchEntry){
  if (!entry.certificate) return null;
  const {source,check,filedBy}=present(state.certificates,entry.certificate);
  const {acceptedKg,intensity}=source;
  return {id:source.id,acceptedKg,intensity,check,filedBy};
}
function intakeDetail(state:State,entry:BatchEntry){
  const available=supplyBalance(state,entry.batch.id);
  return {
    id:entry.batch.id,
    source:entry.batch.supplierLot,
    supplier:entry.batch.supplier,
    pathway:entry.batch.pathway,
    expectedKg:entry.batch.expectedKg,
    status:stage(state,entry),
    acceptedKg:available.acceptedKg,
    heldKg:available.heldKg,
    awaitingKg:entry.batch.expectedKg-available.acceptedKg-available.heldKg,
    releasedKg:available.releasedKg,
    assignedKg:available.reservedKg+available.claimedKg,
    availableKg:available.freeKg,
    certificate:certificateStatus(state,entry),
    scaleTickets:entry.intakes.map(({id,day,ticket,acceptedKg,heldKg})=>({id,day,ticket,acceptedKg,heldKg}))
      .sort((a,b)=>ordered(a.day,b.day)||ordered(a.id,b.id))
  };
}

export function intakeDesk(state:State,actor:Actor,station:string,month:string){
  permissions(actor,['administrator','receiving','reviewer','finance'],station);
  stationOf(state,station);
  const list=[...state.batches.values()].filter(r=>r.batch.station===station&&r.batch.month===month)
    .map(r=>intakeDetail(state,r)).sort((a,b)=>ordered(a.id,b.id));
  const tally={
    'waiting-for-truck':0,'only-held':0,'waiting-for-certificate':0,'waiting-for-review':0,
    rejected:0,'waiting-for-release':0,released:0
  };
  for (const row of list) tally[row.status]++;
  return {
    station,month,stages:tally,
    figures:{
      expectedKg:sum(list.map(x=>x.expectedKg),'签收计划'),
      acceptedKg:sum(list.map(x=>x.acceptedKg),'确认签收'),
      heldKg:sum(list.map(x=>x.heldKg),'暂挂量'),
      awaitingKg:sum(list.map(x=>x.awaitingKg),'尚未签收'),
      releasedKg:sum(list.map(x=>x.releasedKg),'已发布权益'),
      availableKg:sum(list.map(x=>x.availableKg),'待分配权益')
    },
    list
  };
}
