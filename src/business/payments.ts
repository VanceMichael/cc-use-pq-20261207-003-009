import {absent,day,distinct,fields,integer,label,ordered,present,ref,requireValue,sum,vector} from '../core/input.js';
import {permissions} from './directory.js';
import type {Context,Event,Payment,PaymentAdjustment,State} from './model.js';

export function customerPosition(state:State,statement:string,customer:string){
  const entry=present(state.statements,statement);
  const lines=entry.statement.lines.filter(l=>l.customer===customer);
  requireValue(lines.length,'payer-account','账单没有该客户的明细',404);
  const payments=[...state.payments.values()].filter(p=>p.statement===statement&&p.customer===customer);
  const paymentsIds=new Set(payments.map(p=>p.id));
  const adjustments=[...state.paymentAdjustments.values()].filter(a=>paymentsIds.has(a.payment));
  const outstanding=lines.map(line=>{
    const settled=sum(payments.flatMap(p=>p.assignments).filter(x=>x.claim===line.claim).map(x=>x.cents),'申领已收');
    const reversed=sum(adjustments.flatMap(a=>a.assignments).filter(x=>x.claim===line.claim).map(x=>x.cents),'申领退回');
    const received=settled-reversed;
    requireValue(received>=0&&received<=line.dueCents,'payment-balance','收款和账单余额不匹配',500);
    return {claim:line.claim,charge:line.dueCents,received,open:line.dueCents-received};
  });
  return {
    customer,
    lines:outstanding.sort((a,b)=>ordered(a.claim,b.claim)),
    charge:sum(outstanding.map(l=>l.charge),'账面应收'),
    received:sum(outstanding.map(l=>l.received),'已收'),
    open:sum(outstanding.map(l=>l.open),'未收')
  };
}

function assignments(raw:unknown){
  return distinct(vector(raw,1,100,value=>{
    const row=fields(value,['claim','cents']);
    return {claim:ref(row.claim,'申领'),cents:integer(row.cents,1,100_000_000_000_000,'到账分值')};
  }),row=>row.claim).sort((a,b)=>ordered(a.claim,b.claim));
}

function receiptUnique(state:State,bankRef:string){
  requireValue(![...state.payments.values(),...state.paymentAdjustments.values()].some(x=>x.bankRef===bankRef),
    'bank-reference','银行回报编号已使用',409);
}

export function addPayment(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','statement','customer','bankRef','day','currency','total','assignments']);
  const id=ref(v.id,'收款编号');
  absent(state.payments,id);
  const statement=ref(v.statement,'账单编号');
  const entry=present(state.statements,statement);
  permissions(actor,['finance'],entry.statement.station);
  const customer=ref(v.customer,'客户');
  requireValue(entry.dispatch&&entry.receipts.has(customer),'payment-undelivered','账单尚未获该客户签收',409);
  const bankRef=label(v.bankRef,'银行回报编号');
  receiptUnique(state,bankRef);
  const received=day(v.day);
  const signed=entry.receipts.get(customer)!;
  requireValue(received>=signed.receivedAt.slice(0,10)&&received<=at.slice(0,10),
    'payment-date','到账日在回执与登记日期之间');
  requireValue(v.currency===entry.statement.currency,'payment-currency','到账币种与账单不同');
  const items=assignments(v.assignments);
  const total=integer(v.total,1,100_000_000_000_000,'到账合计');
  requireValue(sum(items.map(x=>x.cents),'申领分配')===total,'payment-total','分配合计要和到账量一致');
  const balance=new Map(customerPosition(state,statement,customer).lines.map(l=>[l.claim,l.open]));
  requireValue(items.every(x=>balance.has(x.claim)&&x.cents<=balance.get(x.claim)!),
    'payment-assignment','到账分配含其他客户或超过该申领应收',409);
  const value:Payment={
    id,statement,customer,bankRef,day:received,currency:entry.statement.currency,
    total,assignments:items,registeredAt:at,by:actor.id
  };
  return [{type:'payment-recorded',value}];
}

export function reversePayment(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','payment','bankRef','day','reason','assignments']);
  const id=ref(v.id,'冲回单编号');
  absent(state.paymentAdjustments,id);
  const original=present(state.payments,ref(v.payment,'原到账编号'));
  const entry=present(state.statements,original.statement);
  permissions(actor,['finance'],entry.statement.station);
  const bankRef=label(v.bankRef,'退回流水号');
  receiptUnique(state,bankRef);
  const corrected=day(v.day);
  requireValue(corrected>=original.day&&corrected<=at.slice(0,10),'reverse-date','冲回日期早于到账或晚于今天');
  const previous=[...state.paymentAdjustments.values()].filter(a=>a.payment===original.id);
  const remain=new Map(original.assignments.map(l=>{
    const reversed=sum(previous.flatMap(a=>a.assignments).filter(x=>x.claim===l.claim).map(x=>x.cents),'既有冲回');
    return [l.claim,l.cents-reversed];
  }));
  const items=assignments(v.assignments);
  requireValue(items.every(x=>remain.has(x.claim)&&x.cents<=remain.get(x.claim)!),
    'reverse-assignment','原到账未含这项，或冲回额度超过余额',409);
  const value:PaymentAdjustment={
    id,payment:original.id,bankRef,day:corrected,reason:label(v.reason,'冲回原因',400),
    assignments:items,total:sum(items.map(x=>x.cents),'冲回总额'),registeredAt:at,by:actor.id
  };
  return [{type:'payment-reversed',value}];
}

export function paymentView(state:State,{actor}:Context,id:string,customer:string){
  const entry=present(state.statements,id);
  permissions(actor,['finance','administrator','client'],entry.statement.station,customer);
  if (actor.role==='client'){
    requireValue(entry.dispatch,'payment-hidden','未送达账单',404);
  }
  const position=customerPosition(state,id,customer);
  const payments=[...state.payments.values()].filter(p=>p.statement===id&&p.customer===customer)
    .sort((a,b)=>ordered(a.day,b.day)||ordered(a.id,b.id));
  const selected=new Set(payments.map(p=>p.id));
  const adjustments=[...state.paymentAdjustments.values()].filter(a=>selected.has(a.payment))
    .sort((a,b)=>ordered(a.day,b.day)||ordered(a.id,b.id));
  const visible=actor.role==='client'?payments.map(({by,bankRef,...row})=>row):payments;
  const returns=actor.role==='client'?adjustments.map(({by,bankRef,...row})=>row):adjustments;
  return {statement:id,currency:entry.statement.currency,...position,payments:visible,adjustments:returns};
}
