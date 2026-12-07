import type {Actor,Agreement,State,Use} from '../business/model.js';
import {permissions,stationOf} from '../business/directory.js';
import {ordered,period,present,product,sum} from '../core/input.js';
import {demandBalance} from '../business/claims.js';
import {supplyBalance} from '../business/supply.js';

interface AgreementLine {
  agreement:string;
  customer:string;
  purpose:Use;
  maximum:number;
  given:number;
  reserved:number;
  delivered:number;
  outstanding:number;
  estimateCents:number;
}

function summarize(state:State,agreement:Agreement,month:string):AgreementLine{
  const rows=[...state.demands.values()].filter(({demand})=>demand.agreement===agreement.id&&demand.month===month);
  const balances=rows.map(({demand})=>demandBalance(state,demand.id));
  const given=sum(rows.map(row=>row.demand.kg),'需求量');
  const delivered=sum(balances.map(r=>r.claimedKg),'已交付权益');
  const reserved=sum(balances.map(r=>r.reservedKg),'占用');
  const outstanding=sum(balances.map(r=>r.freeKg),'待分配');
  return {
    agreement:agreement.id,customer:agreement.customer,purpose:agreement.purpose,maximum:agreement.maxKilograms,
    given,reserved,delivered,outstanding,estimateCents:product(outstanding,agreement.centsPerKilogram,'潜在未分配费用')
  };
}

function count(lines:AgreementLine[]){
  return {
    agreements:lines.length,
    requestedKg:sum(lines.map(x=>x.given),'总需求'),
    outstandingKg:sum(lines.map(x=>x.outstanding),'待分配量'),
    reservedKg:sum(lines.map(x=>x.reserved),'已占用量'),
    deliveredKg:sum(lines.map(x=>x.delivered),'已交付量'),
    estimatedOutstandingCents:sum(lines.map(x=>x.estimateCents),'待分配参考费用')
  };
}

export function obligations(state:State,actor:Actor,station:string,rawMonth:unknown){
  permissions(actor,['administrator','planner','finance','reviewer'],station);
  stationOf(state,station);
  const month=period(rawMonth);
  const agreements=[...state.agreements.values()].filter(a=>a.station===station&&
    a.validFrom.slice(0,7)<=month&&month<=a.validThrough.slice(0,7)).sort((a,b)=>ordered(a.id,b.id));
  const lines=agreements.map(a=>summarize(state,a,month));
  const routes=new Map<string,{freeKg:number;certifiedKg:number;issuedKg:number;batches:number}>();
  for (const entry of state.batches.values()){
    if (entry.batch.station!==station||entry.batch.month!==month) continue;
    const balance=supplyBalance(state,entry.batch.id);
    const route=entry.batch.pathway;
    const total=routes.get(route)??{freeKg:0,certifiedKg:0,issuedKg:0,batches:0};
    total.freeKg=sum([total.freeKg,balance.freeKg],'来源路线余量');
    total.certifiedKg=sum([total.certifiedKg,balance.releasedKg],'来源路线证书量');
    total.issuedKg=sum([total.issuedKg,balance.claimedKg],'来源路线发放量');
    total.batches++;
    routes.set(route,total);
  }
  return {
    station,month,...count(lines),lines,
    sourceRoutes:[...routes.entries()].sort(([a],[b])=>ordered(a,b)).map(([pathway,totals])=>({pathway,...totals})),
    claims:[...state.claims.values()].filter(c=>c.month===month&&c.station===station).map(c=>({
      id:c.id,agreement:c.agreement,kg:c.kg,purpose:present(state.agreements,c.agreement).purpose
    })).sort((a,b)=>ordered(a.id,b.id))
  };
}
