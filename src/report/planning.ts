import {ordered,present,product,sum} from '../core/input.js';
import {demandBalance} from '../business/claims.js';
import {agreementFor,permissions} from '../business/directory.js';
import type {Actor,Agreement,BatchEntry,State} from '../business/model.js';
import {supplyBalance} from '../business/supply.js';

interface Window {
  from:string;
  to:string;
}

function eligibility(state:State,entry:BatchEntry,agreement:Agreement,window:Window){
  const balance=supplyBalance(state,entry.batch.id);
  const reasons:string[]=[];
  if (!agreement.pathways.includes(entry.batch.pathway)) reasons.push('pathway-not-in-agreement');
  if (!balance.certificate) reasons.push('certificate-not-released');
  const strength=balance.certificate?.intensity??null;
  if (strength!==null&&strength>agreement.maxIntensity) reasons.push('intensity-above-limit');
  const within=entry.intakes.filter(item=>item.day>=window.from&&item.day<=window.to);
  const acceptedWithin=sum(within.map(item=>item.acceptedKg),'期间内签收');
  if (balance.acceptedKg>acceptedWithin) reasons.push('accepted-outside-agreement');
  if (balance.certificate&&balance.freeKg===0) reasons.push('all-allocated');
  return {
    batch:entry.batch.id,
    pathway:entry.batch.pathway,
    acceptedKg:balance.acceptedKg,
    freeKg:balance.freeKg,
    available:!reasons.length?balance.freeKg:0,
    intensity:strength,
    certificate:balance.certificate?.id??null,
    lastReceipt:entry.intakes.map(i=>i.day).sort(ordered).at(-1)??null,
    reasons
  };
}

export function candidateSummary(state:State,demandId:string){
  const {demand}=present(state.demands,demandId);
  const agreement=agreementFor(state,demand.agreement,demand.station,demand.month);
  const current=demandBalance(state,demand.id);
  const monthClosed=[...state.statements.values()].some(s=>s.statement.station===demand.station&&s.statement.month===demand.month);
  const rows=[...state.batches.values()].filter(x=>x.batch.station===demand.station&&x.batch.month===demand.month)
    .map(entry=>eligibility(state,entry,agreement,{from:agreement.validFrom,to:agreement.validThrough}))
    .sort((a,b)=>Number(b.available>0)-Number(a.available>0)||ordered(a.batch,b.batch));
  const pool=monthClosed?0:sum(rows.map(row=>row.available),'所有可用供给');
  const maxCoverage=Math.min(pool,current.freeKg);
  return {demand,agreement,current,monthClosed,rows,pool,maxCoverage};
}

export function allocationCandidates(state:State,user:Actor,id:string){
  const {demand}=present(state.demands,id);
  permissions(user,['planner','administrator','reviewer'],demand.station);
  const {agreement,current,monthClosed,rows,pool,maxCoverage}=candidateSummary(state,id);
  return {
    demand:id,
    agreement:agreement.id,
    station:demand.station,
    month:demand.month,
    monthClosed,
    totalRequestedKg:demand.kg,
    ...current,
    availableKg:pool,
    maxCoverageKg:maxCoverage,
    estimatedCoverageCents:product(maxCoverage,agreement.centsPerKilogram,'本次可能占用金额'),
    rows
  };
}
