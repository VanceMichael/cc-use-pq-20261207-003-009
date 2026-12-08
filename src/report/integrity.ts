import {digest} from '../core/canonical.js';
import {ordered,sum} from '../core/input.js';
import {demandBalance} from '../business/claims.js';
import {permissions,stationOf} from '../business/directory.js';
import {batchAccount} from '../business/supply.js';
import {carryDifferences,type CarryDifference} from './carry.js';
import {carryUsage,nextMonth} from '../business/carryover.js';
import {customerPosition} from '../business/payments.js';
import type {Actor,State} from '../business/model.js';

interface Indicator {
  kind:'quantity'|'contract'|'evidence'|'receivable';
  entry:string;
  reason:string;
}
function add(errors:Indicator[],kind:Indicator['kind'],entry:string,hasProblem:boolean,reason:string){
  if (hasProblem) errors.push({kind,entry,reason});
}

export function audit(state:State,actor:Actor,station:string,month:string){
  permissions(actor,['finance','administrator','reviewer'],station);
  stationOf(state,station);
  const errors:Indicator[]=[];
  const carryDifferencesList:CarryDifference[]=[];
  const batches=[...state.batches.values()].filter(x=>x.batch.station===station&&x.batch.month===month);
  const demands=[...state.demands.values()].filter(x=>x.demand.station===station&&x.demand.month===month);
  const claims=[...state.claims.values()].filter(x=>x.station===station&&x.month===month);
  const statements=[...state.statements.values()].filter(x=>x.statement.station===station&&x.statement.month===month);
  for (const claim of claims){
    const agreement=state.agreements.get(claim.agreement);
    add(errors,'contract',claim.id,!agreement||agreement.customer!==claim.customer||
      agreement.station!==station||agreement.purpose!==claim.purpose,'申领与冻结协议不同');
    add(errors,'quantity',claim.id,claim.kg!==sum(claim.lines.map(l=>l.kg),'逐项权益量'),'发放合计不对应明细');
    add(errors,'quantity',claim.id,claim.dueCents!==claim.kg*claim.centsPerKilogram,'金额不对应冻结单价');
    for (const line of claim.lines){
      const proof=state.certificates.get(line.certificate);
      add(errors,'evidence',claim.id,!proof||proof.source.batch!==line.batch||proof.source.method!==line.method||
        proof.source.intensity!==line.intensity||proof.source.evidence!==line.evidence||
        proof.check?.outcome!=='approve','明细与原证书内容或审核记录不一致');
    }
  }
  // 批次守恒是跨月口径：结转到次月发放的凭证仍引用原月批次，故按全部凭证汇总
  const issuedByBatchAll=new Map<string,number>();
  for (const claim of state.claims.values()){
    for (const line of claim.lines){
      issuedByBatchAll.set(line.batch,sum([issuedByBatchAll.get(line.batch)??0,line.kg],'批次全部已发量'));
    }
  }
  for (const entry of batches){
    const account=batchAccount(state,entry.batch.id);
    add(errors,'quantity',entry.batch.id,entry.batch.expectedKg<account.acceptedKg+account.heldKg,'签收超过计划');
    add(errors,'quantity',entry.batch.id,account.releasedKg>account.acceptedKg,'释放量高于签收量');
    const issuedOnBatch=account.claimedKg+account.carryClaimedKg+account.terminalClaimedKg;
    add(errors,'quantity',entry.batch.id,issuedOnBatch!==(issuedByBatchAll.get(entry.batch.id)??0),
      '台账占用与实际发放不一致');
    const disposition=account.freeKg+account.reservedKg+account.claimedKg+account.carryOutKg+
      account.terminalClaimedKg+account.revokedExitedKg+account.expiredZeroedKg;
    add(errors,'quantity',entry.batch.id,disposition!==account.releasedKg,
      '批次量在可用、占用、结转、撤销退出、过期归零之间不守恒');
  }
  // 结转单核对：来源、约定、月序与撤销/过期数量
  const carryInScope=[...state.carryovers.values()].map(e=>e.carryover)
    .filter(c=>c.station===station&&(c.sourceMonth===month||c.targetMonth===month))
    .sort((a,b)=>ordered(a.id,b.id));
  for (const carry of carryInScope){
    add(errors,'quantity',carry.id,carry.kg!==sum(carry.lines.map(l=>l.kg),'结转来源行'),'结转合计与明确来源行不一致');
    add(errors,'quantity',carry.id,carry.targetMonth!==nextMonth(carry.sourceMonth),'结转目标月不是原月的后一业务月');
    const agreement=state.agreements.get(carry.agreement);
    add(errors,'contract',carry.id,!agreement||agreement.station!==station||agreement.purpose!==carry.purpose,
      '结转用途与原约定不一致');
    for (const line of carry.lines){
      const batchEntry=state.batches.get(line.batch);
      const proof=state.certificates.get(line.certificate);
      add(errors,'evidence',carry.id,!batchEntry||batchEntry.batch.station!==station||
        batchEntry.batch.month!==carry.sourceMonth||batchEntry.releasedCertificate!==line.certificate,
        '结转来源批次或证书无法对应原月已发布签收');
      add(errors,'evidence',carry.id,!proof||proof.check?.outcome!=='approve','结转来源证书未经复核批准');
    }
    const usage=carryUsage(state,carry);
    if (carry.status==='revoked'&&carry.revoked){
      add(errors,'quantity',carry.id,carry.revoked.issuedKg!==usage.claimedKg,
        '撤销记录保留的已发量与现存凭证不一致');
      add(errors,'quantity',carry.id,carry.revoked.exitedKg!==carry.kg-carry.revoked.issuedKg,
        '撤销退出量与结转份额不守恒');
      carryDifferencesList.push(...carryDifferences(state,carry));
    }
    if (carry.status==='expired'&&carry.expired){
      add(errors,'quantity',carry.id,carry.expired.expiredKg!==carry.kg-usage.claimedKg,
        '过期归零量与结转份额不守恒');
    }
  }
  for (const entry of demands){
    const balance=demandBalance(state,entry.demand.id);
    const claimTotal=sum(claims.filter(claim=>claim.demand===entry.demand.id).map(claim=>claim.kg),'需求已发量');
    add(errors,'quantity',entry.demand.id,balance.claimedKg!==claimTotal,'需求和实际发放不一致');
  }
  for (const entry of statements){
    let expected=0;
    const id=entry.statement.id;
    const customers=new Set<string>();
    for (const line of entry.statement.lines){
      const original=state.claims.get(line.claim);
      add(errors,'evidence',id,!original||line.proof!==digest(original),'账单条目无法确认对应原申领');
      if (original) expected=sum([expected,original.dueCents],'账单关联金额');
      customers.add(line.customer);
    }
    add(errors,'receivable',id,entry.statement.totalCents!==expected,'账单总额与申领不一致');
    const position=[...customers].map(customer=>customerPosition(state,id,customer));
    const charge=sum(position.map(p=>p.charge),'账单应收');
    const receipts=sum(position.map(p=>p.received),'账单已收');
    const outstanding=sum(position.map(p=>p.open),'账单剩余');
    add(errors,'receivable',id,entry.statement.totalCents!==charge||receipts+outstanding!==charge,'已收、未收与原账结算不平');
    add(errors,'evidence',id,entry.statement.proof!==digest({station,month,lines:entry.statement.lines}),'冻结账单摘要不一致');
  }
  return {
    station,month,balanced:!errors.length,
    counts:{batches:batches.length,demands:demands.length,claims:claims.length,statements:statements.length,
      carryovers:carryInScope.length},
    carryDifferences:carryDifferencesList.sort((a,b)=>ordered(a.claim,b.claim)),
    errors:errors.sort((a,b)=>ordered(a.kind,b.kind)||ordered(a.entry,b.entry)||ordered(a.reason,b.reason))
  };
}
