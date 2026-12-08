import {digest} from '../core/canonical.js';
import {ordered,present,product,requireValue,sum} from '../core/input.js';
import {permissions} from '../business/directory.js';
import {supplyBalance} from '../business/supply.js';
import {carryEvidence} from './carry.js';
import type {Actor,Certificate,Intake,State} from '../business/model.js';

interface Copy {
  batch:string;
  station:string;
  lot:string;
  pathway:string;
  procurement:string;
  approvedBy:string;
  approvedAt:string;
  certificate:Certificate;
  intakes:Intake[];
  measured:{acceptedKg:number;heldKg:number;quantityOutsideCertificateKg:number};
}

function sourceCopy(state:State,batchId:string,certificateId:string):Copy{
  const entry=present(state.batches,batchId);
  const proof=present(state.certificates,certificateId);
  const balance=supplyBalance(state,batchId);
  requireValue(balance.certificate?.id===certificateId&&proof.check?.outcome==='approve',
    'evidence-mismatch','发放记录的签收证书无法核对',500);
  return {
    batch:entry.batch.id,
    station:entry.batch.station,
    lot:entry.batch.supplierLot,
    pathway:entry.batch.pathway,
    procurement:entry.batch.sourceRef,
    approvedBy:proof.check.signer,
    approvedAt:proof.check.at,
    certificate:proof.source,
    measured:{
      acceptedKg:balance.acceptedKg,
      heldKg:balance.heldKg,
      quantityOutsideCertificateKg:balance.acceptedKg-balance.releasedKg
    },
    intakes:[...entry.intakes].sort((a,b)=>ordered(a.day,b.day)||ordered(a.id,b.id))
  };
}

function claimCopy(state:State,id:string,withBatch:(a:string,b:string)=>void){
  const claim=present(state.claims,id);
  for (const line of claim.lines) withBatch(line.batch,line.certificate);
  const intensities=new Map<string,number[]>();
  for (const line of claim.lines){
    const group=intensities.get(line.method)??[];
    group.push(product(line.kg,line.intensity,'凭证强度加权量'));
    intensities.set(line.method,group);
  }
  const methodBreakdown=[...intensities.entries()].sort(([a],[b])=>ordered(a,b)).map(([method,values])=>({
    method,
    kilograms:sum(claim.lines.filter(line=>line.method===method).map(line=>line.kg),'口径分组权益量'),
    intensityWeight:sum(values,'口径分组加权强度')
  }));
  const weight=sum(claim.lines.map(row=>row.kg),'凭证明细量');
  requireValue(claim.kg===weight&&claim.dueCents===product(weight,claim.centsPerKilogram,'凭证明细金额'),
    'claim-proof','凭证金额与计量无法复算',500);
  const allocation=present(state.allocations,claim.allocation);
  requireValue(allocation.claim===id,'allocation-proof','占用记录不指向当前凭证',500);
  return {
    id,
    agreement:present(state.agreements,claim.agreement),
    demand:present(state.demands,claim.demand).demand,
    allocation:allocation.allocation,
    kg:weight,
    priceCents:claim.centsPerKilogram,
    dueCents:claim.dueCents,
    lines:claim.lines,
    methodBreakdown,
    fingerprint:digest(claim)
  };
}

export function packet(state:State,actor:Actor,id:string){
  const entry=present(state.statements,id);
  const {statement}=entry;
  permissions(actor,['administrator','finance','reviewer'],statement.station);
  const seen=new Map<string,Copy>();
  const index=(batch:string,certificate:string)=>{
    const original=seen.get(batch);
    requireValue(!original||original.certificate.id===certificate,'batch-conflict','同批次收到两个有效版本',500);
    if (!original) seen.set(batch,sourceCopy(state,batch,certificate));
  };
  const claims=statement.lines.map(line=>{
    const receipt=claimCopy(state,line.claim,index);
    requireValue(line.proof===receipt.fingerprint&&line.dueCents===receipt.dueCents,
      'line-proof','结算条目已偏离冻结凭证',500);
    return receipt;
  });
  // 账单若含结转接续的凭证，导出结转单、两次决定（确认与撤销/过期）、
  // 原月签收批次与原月结算单，保证账单可同时追溯原月签收和结转决定。
  const carryIds=[...new Set(statement.lines
    .map(line=>state.claims.get(line.claim)?.carryover)
    .filter((value):value is string=>typeof value==='string'))].sort(ordered);
  const carryovers=carryIds.map(id=>carryEvidence(state,id));
  const sourceMonths=new Set(carryovers.map(c=>c.sourceMonth));
  const sourceStatements=[...state.statements.values()]
    .filter(entry=>entry.statement.station===statement.station&&
      sourceMonths.has(entry.statement.month)&&entry.statement.id!==statement.id)
    .map(entry=>({id:entry.statement.id,month:entry.statement.month}))
    .sort((a,b)=>ordered(a.month,b.month)||ordered(a.id,b.id));
  const document={
    schema:1,
    statement,
    claims,
    sourceBatches:[...seen.values()].sort((a,b)=>ordered(a.batch,b.batch)),
    ...(carryovers.length?{carryovers,sourceStatements}:{})
  };
  return {document,fingerprint:digest(document)};
}
