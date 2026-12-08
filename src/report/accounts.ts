import {digest} from '../core/canonical.js';
import {ordered,present,product,requireValue,sum} from '../core/input.js';
import {demandBalance} from '../business/claims.js';
import {permissions,stationOf} from '../business/directory.js';
import {batchAccount,supplyBalance} from '../business/supply.js';
import {carryUsage} from '../business/carryover.js';
import type {Actor,State} from '../business/model.js';

export function supplyView(state:State,user:Actor,id:string){
  const entry=present(state.batches,id);
  permissions(user,['administrator','receiving','planner','reviewer','finance'],entry.batch.station);
  const balance=supplyBalance(state,id);
  const account=batchAccount(state,id);
  const checked=entry.certificate?present(state.certificates,entry.certificate):null;
  const assigned=[...state.allocations.values()].flatMap(hold=>{
    const matches=hold.allocation.items.filter(line=>line.batch===id);
    return matches.map(line=>({
      ...line,
      allocation:hold.allocation.id,
      demand:hold.allocation.demand,
      carryover:hold.allocation.carryover??null,
      state:hold.releasedNote?'released':hold.claim?'issued':'reserved',
      releasedNote:hold.releasedNote,
      claim:hold.claim
    }));
  }).sort((a,b)=>ordered(a.allocation,b.allocation));
  return {
    batch:entry.batch,
    intakes:entry.intakes,
    certificate:checked,
    release:balance.certificate?.id??null,
    balance:{
      acceptedKg:balance.acceptedKg,heldKg:balance.heldKg,releasedKg:balance.releasedKg,
      reservedKg:balance.reservedKg,claimedKg:balance.claimedKg,freeKg:balance.freeKg,
      carryOutKg:account.carryOutKg,carryReservedKg:account.carryReservedKg,
      carryClaimedKg:account.carryClaimedKg,carryAvailableKg:account.carryAvailableKg,
      terminalClaimedKg:account.terminalClaimedKg,
      revokedExitedKg:account.revokedExitedKg,expiredZeroedKg:account.expiredZeroedKg,
      carryBuckets:account.carryBuckets
    },
    allocations:assigned
  };
}

export function demandView(state:State,user:Actor,id:string){
  const {demand,raisedBy}=present(state.demands,id);
  const agreement=present(state.agreements,demand.agreement);
  permissions(user,['administrator','planner','reviewer','finance','client'],demand.station,agreement.customer);
  const allocations=[...state.allocations.values()].filter(entry=>entry.allocation.demand===id)
    .sort((a,b)=>ordered(a.allocation.id,b.allocation.id))
    .map(entry=>({
      id:entry.allocation.id,
      kg:entry.allocation.kg,
      state:entry.releasedNote?'released':entry.claim?'issued':'reserved',
      claim:entry.claim
    }));
  return {demand,raisedBy,customer:agreement.customer,use:agreement.purpose,balance:demandBalance(state,id),allocations};
}

export function agreementView(state:State,user:Actor,id:string){
  const agreement=present(state.agreements,id);
  permissions(user,['administrator','planner','reviewer','finance','client'],agreement.station,agreement.customer);
  const byMonth=new Map<string,{requests:number;usedKg:number;issuedKg:number;openKg:number}>();
  for (const entry of state.demands.values()){
    const {demand}=entry;
    if (demand.agreement!==id) continue;
    const totals=byMonth.get(demand.month)??{requests:0,usedKg:0,issuedKg:0,openKg:0};
    const balance=demandBalance(state,demand.id);
    totals.requests++;
    totals.usedKg+=demand.kg;
    totals.issuedKg+=balance.claimedKg;
    totals.openKg+=balance.reservedKg;
    byMonth.set(demand.month,totals);
  }
  return {agreement,months:[...byMonth.entries()].sort(([a],[b])=>ordered(a,b)).map(([month,values])=>({
    month,...values,remainingAgreementKg:agreement.maxKilograms-values.usedKg
  }))};
}

export function claimView(state:State,user:Actor,id:string){
  const claim=present(state.claims,id);
  permissions(user,['administrator','planner','reviewer','finance','client'],claim.station,claim.customer);
  const included=claim.lines.map(line=>{
    const batch=present(state.batches,line.batch);
    const cert=present(state.certificates,line.certificate);
    return {
      ...line,
      batchPathway:batch.batch.pathway,
      evidenceIndex:line.evidence,
      sourceReference:batch.batch.sourceRef,
      verification:cert.check?.at??null
    };
  });
  const statement=[...state.statements.values()].find(entry=>entry.statement.lines.some(line=>line.claim===id));
  const visibleStatement=statement&&(user.role!=='client'||statement.dispatch!==null);
  return {
    ...claim,
    proof:digest(claim),
    amountUnit:'cents',
    lines:included,
    statement:visibleStatement?statement.statement.id:null
  };
}

export function stationView(state:State,user:Actor,station:string,month:string){
  permissions(user,['administrator','receiving','planner','reviewer','finance'],station);
  const directory=stationOf(state,station);
  const batches=[...state.batches.values()].filter(entry=>entry.batch.station===station&&entry.batch.month===month);
  const balances=batches.map(entry=>supplyBalance(state,entry.batch.id));
  const accounts=batches.map(entry=>batchAccount(state,entry.batch.id));
  const demands=[...state.demands.values()].filter(entry=>entry.demand.station===station&&entry.demand.month===month);
  const claims=[...state.claims.values()].filter(claim=>claim.station===station&&claim.month===month);
  const statement=[...state.statements.values()].find(entry=>entry.statement.station===station&&entry.statement.month===month);
  // 原月视角：本月批次上的结转划出、撤销退出与过期归零
  const asSource={
    carryOutKg:sum(accounts.map(x=>x.carryOutKg),'已结转锁定量'),
    carryClaimedKg:sum(accounts.map(x=>x.carryClaimedKg),'结转内已发量'),
    revokedExitedKg:sum(accounts.map(x=>x.revokedExitedKg),'撤销退出量'),
    expiredZeroedKg:sum(accounts.map(x=>x.expiredZeroedKg),'过期归零量'),
    terminalClaimedKg:sum(accounts.map(x=>x.terminalClaimedKg),'终结结转保留凭证量')
  };
  // 次月视角：指向本月的结转池及其被占用/发放情况；终结单的未发量不计入可用
  const targetCarries=[...state.carryovers.values()].map(e=>e.carryover)
    .filter(c=>c.station===station&&c.targetMonth===month);
  const targetUsage=targetCarries.map(c=>({carry:c,usage:carryUsage(state,c)}));
  const activeTarget=targetUsage.filter(x=>x.carry.status==='confirmed');
  const asTarget={
    orders:targetCarries.length,
    carriedKg:sum(targetCarries.map(c=>c.kg),'结转池总量'),
    reservedKg:sum(activeTarget.map(x=>x.usage.reservedKg),'结转池已预约量'),
    claimedKg:sum(activeTarget.map(x=>x.usage.claimedKg),'结转池已发量'),
    availableKg:sum(activeTarget.map(x=>Math.max(0,x.usage.availableKg)),'结转池剩余可用量'),
    revokedExitedKg:sum(targetCarries.map(c=>c.revoked?.exitedKg??0),'撤销退出量'),
    expiredZeroedKg:sum(targetCarries.map(c=>c.expired?.expiredKg??0),'过期归零量'),
    pendingDifferenceKg:sum(targetCarries.filter(c=>c.status==='revoked')
      .map(c=>c.revoked?.issuedKg??0),'撤销待核差额量'),
    revokedOrders:targetCarries.filter(c=>c.status==='revoked').length,
    expiredOrders:targetCarries.filter(c=>c.status==='expired').length
  };
  return {
    station:directory.id,
    month,
    open:!statement,
    areas:{
      intakeCount:sum(batches.map(({intakes})=>intakes.length),'签收数'),
      batches:batches.length,
      heldKg:sum(balances.map(x=>x.heldKg),'暂挂量'),
      acceptedKg:sum(balances.map(x=>x.acceptedKg),'签收量'),
      availableKg:sum(balances.map(x=>x.freeKg),'可分配量'),
      reservedKg:sum(balances.map(x=>x.reservedKg),'占用量'),
      issuedKg:sum(balances.map(x=>x.claimedKg),'已发量'),
      requestedKg:sum(demands.map(x=>x.demand.kg),'需求量')
    },
    carry:{asSourceMonth:asSource,asTargetMonth:asTarget},
    estimateCents:sum(claims.map(x=>x.dueCents),'已发预计费用'),
    statement:statement?.statement.id??null
  };
}

export function statementView(state:State,user:Actor,id:string){
  const entry=present(state.statements,id);
  const {statement,dispatch}=entry;
  if (user.role==='client'){
    const own=statement.lines.filter(x=>x.customer===user.customer);
    requireValue(dispatch&&own.length,'statement-scope','找不到该客户已送达的账单',404);
    return {
      id,station:statement.station,month:statement.month,currency:statement.currency,
      lines:own,ownKg:sum(own.map(x=>x.kg),'客户量'),ownCents:sum(own.map(x=>x.dueCents),'客户金额'),
      receipt:entry.receipts.get(user.customer!)??null
    };
  }
  permissions(user,['administrator','finance'],statement.station);
  const clients=[...new Set(statement.lines.map(x=>x.customer))].sort(ordered);
  return {
    statement,dispatch,
    accounts:clients.map(customer=>({customer,receipt:entry.receipts.get(customer)??null}))
  };
}

export function traceLine(state:State,user:Actor,id:string,claimId:string){
  const {statement,dispatch}=present(state.statements,id);
  const line=statement.lines.find(x=>x.claim===claimId);
  requireValue(line,'statement-line','账单不含该凭证',404);
  if (user.role==='client'){
    requireValue(dispatch&&line.customer===user.customer,'statement-line','账单不含该凭证',404);
  } else {
    permissions(user,['administrator','finance'],statement.station);
  }
  const claim=present(state.claims,line.claim);
  requireValue(line.proof===digest(claim)&&claim.dueCents===product(line.kg,claim.centsPerKilogram,'凭证应付'),
    'statement-drift','冻结账单和凭证不一致',500);
  return {line,claim:claimView(state,user,claimId)};
}
