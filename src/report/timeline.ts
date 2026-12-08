import {permissions} from '../business/directory.js';
import type {Actor,Event,State} from '../business/model.js';
import {ordered,present,requireValue,selected} from '../core/input.js';

export const subjects=['batch','demand','claim','statement','carryover'] as const;
export type Subject=typeof subjects[number];

export interface JournalLine {
  sequence:number;
  at:string;
  actor:string;
  hash:string;
  events:Event[];
}

interface Links {
  batch:Set<string>;
  certificate:Set<string>;
  demand:Set<string>;
  allocation:Set<string>;
  claim:Set<string>;
  statement:Set<string>;
  payment:Set<string>;
  carryover:Set<string>;
}

function links():Links{
  return {
    batch:new Set(),
    certificate:new Set(),
    demand:new Set(),
    allocation:new Set(),
    claim:new Set(),
    statement:new Set(),
    payment:new Set(),
    carryover:new Set()
  };
}

function addClaim(state:State,chain:Links,id:string){
  const claim=present(state.claims,id);
  chain.claim.add(claim.id);
  chain.demand.add(claim.demand);
  chain.allocation.add(claim.allocation);
  for (const row of claim.lines){
    chain.batch.add(row.batch);
    chain.certificate.add(row.certificate);
  }
}

function fromDemand(state:State,id:string){
  const chain=links();
  chain.demand.add(id);
  for (const hold of state.allocations.values()){
    if (hold.allocation.demand!==id) continue;
    chain.allocation.add(hold.allocation.id);
    if (hold.claim) addClaim(state,chain,hold.claim);
  }
  return chain;
}

function fromBatch(state:State,id:string){
  const chain=links();
  const entry=present(state.batches,id);
  chain.batch.add(id);
  if (entry.certificate) chain.certificate.add(entry.certificate);
  for (const hold of state.allocations.values()){
    if (!hold.allocation.items.some(x=>x.batch===id)) continue;
    chain.allocation.add(hold.allocation.id);
    if (hold.claim) chain.claim.add(hold.claim);
  }
  return chain;
}

function fromStatement(state:State,id:string){
  const chain=links();
  const entry=present(state.statements,id);
  chain.statement.add(id);
  for (const line of entry.statement.lines) addClaim(state,chain,line.claim);
  for (const payment of state.payments.values()){
    if (payment.statement===id) chain.payment.add(payment.id);
  }
  return chain;
}

function fromCarryover(state:State,id:string){
  const chain=links();
  const carry=present(state.carryovers,id).carryover;
  chain.carryover.add(id);
  for (const line of carry.lines){
    chain.batch.add(line.batch);
    chain.certificate.add(line.certificate);
  }
  for (const hold of state.allocations.values()){
    if (hold.allocation.carryover!==id) continue;
    chain.allocation.add(hold.allocation.id);
    chain.demand.add(hold.allocation.demand);
    if (hold.claim) addClaim(state,chain,hold.claim);
  }
  return chain;
}

function target(state:State,subject:Subject,id:string){
  if (subject==='batch') return {
    station:present(state.batches,id).batch.station,
    chain:fromBatch(state,id)
  };
  if (subject==='demand') return {
    station:present(state.demands,id).demand.station,
    chain:fromDemand(state,id)
  };
  if (subject==='statement') return {
    station:present(state.statements,id).statement.station,
    chain:fromStatement(state,id)
  };
  if (subject==='carryover') return {
    station:present(state.carryovers,id).carryover.station,
    chain:fromCarryover(state,id)
  };
  const chain=links();
  addClaim(state,chain,id);
  return {station:present(state.claims,id).station,chain};
}

function match(chain:Links,event:Event){
  switch (event.type){
    case 'batch-instructed': return chain.batch.has(event.value.id);
    case 'intake-recorded': return chain.batch.has(event.value.batch);
    case 'certificate-filed': return chain.certificate.has(event.value.id);
    case 'certificate-checked': return chain.certificate.has(event.certificate);
    case 'batch-released': return chain.batch.has(event.batch);
    case 'demand-placed': return chain.demand.has(event.value.id);
    case 'allocation-reserved': return chain.allocation.has(event.value.id);
    case 'allocation-released': return chain.allocation.has(event.allocation);
    case 'claim-issued': return chain.claim.has(event.value.id);
    case 'carryover-registered': return chain.carryover.has(event.value.id);
    case 'carryover-confirmed':
    case 'carryover-revoked':
    case 'carryover-expired': return chain.carryover.has(event.carryover);
    case 'statement-issued': return chain.statement.has(event.value.id);
    case 'statement-dispatched':
    case 'statement-received': return chain.statement.has(event.statement);
    case 'payment-recorded': return chain.payment.has(event.value.id);
    case 'payment-reversed': return chain.payment.has(event.value.payment);
    default: return false;
  }
}

export function timeline(state:State,user:Actor,raw:unknown,id:string,entries:JournalLine[],after:number){
  const subject=selected(raw,subjects,'台账记录类别');
  const {station,chain}=target(state,subject,id);
  permissions(user,['administrator','finance','reviewer'],station);
  const matches=entries.filter(line=>line.sequence>after).flatMap(line=>{
    const included=line.events.filter(event=>match(chain,event));
    return included.length?[{sequence:line.sequence,at:line.at,actor:line.actor,hash:line.hash,events:included}]:[];
  });
  requireValue(matches.every((line,index)=>index===0||matches[index-1].sequence<line.sequence),
    'timeline-order','台账证据顺序有误',500);
  const take=matches.slice(0,100);
  const linked=Object.fromEntries(Object.entries(chain).map(([kind,values])=>[kind,[...values].sort(ordered)]));
  return {
    subject,id,station,
    after,
    next:matches.length>take.length?take.at(-1)!.sequence:null,
    linked,
    events:take
  };
}
