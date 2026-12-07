import {digest} from '../core/canonical.js';
import {absent,fields,label,ordered,period,present,ref,requireValue,sum} from '../core/input.js';
import {ensureOpen,permissions,stationOf} from './directory.js';
import type {Context,Event,State,StatementLine} from './model.js';

export function settlementPreview(state:State,station:string,month:string){
  stationOf(state,station);
  const current=[...state.claims.values()].filter(claim=>claim.station===station&&claim.month===month)
    .sort((a,b)=>ordered(a.id,b.id));
  const lines:StatementLine[]=current.map(claim=>({
    claim:claim.id,
    customer:claim.customer,
    agreement:claim.agreement,
    purpose:claim.purpose,
    kg:claim.kg,
    dueCents:claim.dueCents,
    proof:digest(claim)
  }));
  const pending=[...state.allocations.values()].filter(entry=>{
    if (entry.claim||entry.releasedNote!==null||entry.allocation.station!==station) return false;
    return present(state.demands,entry.allocation.demand).demand.month===month;
  }).map(entry=>entry.allocation.id).sort(ordered);
  const missing=[...state.batches.values()].filter(entry=>
    entry.batch.station===station&&entry.batch.month===month&&entry.intakes.length&&!entry.releasedCertificate
  ).map(entry=>entry.batch.id).sort(ordered);
  const totalKg=sum(lines.map(l=>l.kg),'结算额度');
  const totalCents=sum(lines.map(l=>l.dueCents),'结算金额');
  const proof=digest({station,month,lines});
  return {lines,pending,missing,totalKg,totalCents,proof};
}

export function issueStatement(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','station','month','proof']);
  const id=ref(v.id,'账单编号');
  const station=ref(v.station,'站点');
  const month=period(v.month);
  const observed=label(v.proof,'核对摘要',64);
  permissions(actor,['finance'],station);
  const directory=stationOf(state,station);
  absent(state.statements,id);
  ensureOpen(state,station,month);
  requireValue(month<at.slice(0,7),'statement-period','业务月结束后方可关账');
  const {lines,pending,missing,totalKg,totalCents,proof}=settlementPreview(state,station,month);
  requireValue(lines.length,'statement-empty','没有可以出具的已发权益',409);
  requireValue(!pending.length&&!missing.length,'statement-pending',
    '未发放占用或未确认签收：'+[...pending,...missing].join(', '),409);
  requireValue(observed===proof,'statement-changed','申领明细已变化，重新核对后出具',409);
  return [{
    type:'statement-issued',
    value:{id,station,month,issuedAt:at,by:actor.id,currency:directory.currency,lines,totalKg,totalCents,proof}
  }];
}

export function dispatchStatement(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['statement','reference']);
  const id=ref(v.statement,'账单编号');
  const entry=present(state.statements,id);
  permissions(actor,['finance'],entry.statement.station);
  requireValue(entry.dispatch===null,'dispatch-state','账单已有送达编号',409);
  const reference=label(v.reference,'送达编号');
  requireValue(![...state.statements.values()].some(x=>x.dispatch?.reference===reference),
    'dispatch-ref','送达编号已用于另一份账单',409);
  return [{type:'statement-dispatched',statement:id,reference,at}];
}

export function receiveStatement(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['statement','code']);
  const id=ref(v.statement,'账单编号');
  const entry=present(state.statements,id);
  const customer=actor.customer??'';
  permissions(actor,['client'],undefined,customer);
  requireValue(entry.dispatch&&entry.statement.lines.some(line=>line.customer===customer),
    'receipt-unavailable','找不到已送达本站客户的账单',404);
  requireValue(!entry.receipts.has(customer),'receipt-repeat','当前客户已经签收',409);
  const code=label(v.code,'签收回执号');
  requireValue(![...state.statements.values()].some(x=>x.receipts.get(customer)?.code===code),
    'receipt-code','回执号已在该客户名下使用',409);
  return [{type:'statement-received',statement:id,customer,code,at}];
}
