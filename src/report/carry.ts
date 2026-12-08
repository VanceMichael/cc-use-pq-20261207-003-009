import {ordered,present,ref,sum} from '../core/input.js';
import {agreementFor,permissions,stationOf} from '../business/directory.js';
import {batchAccount} from '../business/supply.js';
import {carryUsage} from '../business/carryover.js';
import {candidateSummary} from './planning.js';
import type {Actor,Carryover,State,Use} from '../business/model.js';

export interface CarryDifference {
  claim:string;
  customer:string;
  agreement:string;
  purpose:Use;
  kg:number;
  dueCents:number;
  reason:string;
  revokedAt:string;
  status:'pending-verification';
}

/** 撤销后仍保留的已发凭证即“待核差额”：凭证是当时事实，不随撤销抹除 */
export function carryDifferences(state:State,carry:Carryover):CarryDifference[]{
  if (carry.status!=='revoked'||!carry.revoked) return [];
  const usage=carryUsage(state,carry);
  const rows:CarryDifference[]=[];
  for (const row of usage.allocations){
    if (row.state!=='issued'||!row.claim) continue;
    const claim=present(state.claims,row.claim);
    rows.push({
      claim:claim.id,
      customer:claim.customer,
      agreement:claim.agreement,
      purpose:claim.purpose,
      kg:claim.kg,
      dueCents:claim.dueCents,
      reason:carry.revoked.reason,
      revokedAt:carry.revoked.at,
      status:'pending-verification'
    });
  }
  return rows.sort((a,b)=>ordered(a.claim,b.claim));
}

function sourceLinesView(state:State,carry:Carryover){
  return carry.lines.map(line=>{
    const entry=present(state.batches,line.batch);
    const cert=present(state.certificates,line.certificate);
    const account=batchAccount(state,line.batch);
    const bucket=account.carryBuckets.find(row=>row.carryover===carry.id)??null;
    return {
      batch:line.batch,
      supplierLot:entry.batch.supplierLot,
      pathway:entry.batch.pathway,
      sourceMonth:entry.batch.month,
      certificate:line.certificate,
      certificateAcceptedKg:cert.source.acceptedKg,
      intensity:cert.source.intensity,
      certificateCheck:cert.check?{outcome:cert.check.outcome,signer:cert.check.signer,at:cert.check.at}:null,
      signedDays:entry.intakes.map(i=>i.day).sort(ordered),
      ticketCount:entry.intakes.length,
      carriedKg:line.kg,
      bucket
    };
  }).sort((a,b)=>ordered(a.batch,b.batch));
}

export function carryView(state:State,user:Actor,id:string){
  const carry=present(state.carryovers,ref(id,'结转单号')).carryover;
  permissions(user,['administrator','planner','reviewer','finance','receiving'],carry.station);
  const usage=carryUsage(state,carry);
  const differences=carryDifferences(state,carry);
  const statements=[...state.statements.values()]
    .filter(entry=>entry.statement.station===carry.station&&
      entry.statement.lines.some(line=>line.claim&&state.claims.get(line.claim)?.carryover===carry.id))
    .map(entry=>({id:entry.statement.id,month:entry.statement.month,issuedAt:entry.statement.issuedAt}))
    .sort((a,b)=>ordered(a.month,b.month)||ordered(a.id,b.id));
  const sourceStatements=[...state.statements.values()]
    .filter(entry=>entry.statement.station===carry.station&&entry.statement.month===carry.sourceMonth)
    .map(entry=>({id:entry.statement.id,month:entry.statement.month}))
    .sort((a,b)=>ordered(a.id,b.id));
  return {
    carryover:carry,
    usage,
    sourceLines:sourceLinesView(state,carry),
    differences,
    differenceKg:sum(differences.map(d=>d.kg),'待核差额量'),
    differenceCents:sum(differences.map(d=>d.dueCents),'待核差额金额'),
    targetStatements:statements,
    sourceStatements
  };
}

interface LineOption {
  batch:string;
  certificate:string;
  pathway:string;
  intensity:number;
  carriedKg:number;
  remainingKg:number;
  purposeMatch:boolean;
  pathwayOk:boolean;
  intensityOk:boolean;
  eligible:boolean;
  reasons:string[];
}
interface CarryOption {
  id:string;
  status:Carryover['status'];
  sourceMonth:string;
  targetMonth:string;
  authorizingAgreement:string;
  carryPurpose:Use;
  deadline:string;
  kg:number;
  poolAvailableKg:number;
  eligible:boolean;
  availableForDemandKg:number;
  reasons:string[];
  lines:LineOption[];
}

function carryOptionForDemand(state:State,carry:Carryover,purpose:Use,pathways:readonly string[],maxIntensity:number):CarryOption{
  const reasons:string[]=[];
  const purposeMatch=purpose===carry.purpose;
  if (!purposeMatch) reasons.push('carry-purpose-mismatch');
  if (carry.status!=='confirmed') reasons.push('carry-'+carry.status);
  const lines:LineOption[]=carry.lines.map(line=>{
    const batchEntry=present(state.batches,line.batch);
    const cert=present(state.certificates,line.certificate);
    const bucket=batchAccount(state,line.batch).carryBuckets.find(row=>row.carryover===carry.id);
    const pathwayOk=pathways.includes(batchEntry.batch.pathway);
    const intensityOk=cert.source.intensity<=maxIntensity;
    const lineReasons:string[]=[];
    if (!purposeMatch) lineReasons.push('carry-purpose-mismatch');
    if (!pathwayOk) lineReasons.push('pathway-not-in-agreement');
    if (!intensityOk) lineReasons.push('intensity-above-limit');
    if (carry.status!=='confirmed') lineReasons.push('carry-'+carry.status);
    const remaining=bucket?.availableKg??0;
    if (carry.status==='confirmed'&&remaining===0) lineReasons.push('carry-allocated');
    const eligible=lineReasons.length===0&&remaining>0;
    for (const reason of lineReasons){
      if (!reasons.includes(reason)) reasons.push(reason);
    }
    return {
      batch:line.batch,certificate:line.certificate,pathway:batchEntry.batch.pathway,
      intensity:cert.source.intensity,carriedKg:line.kg,remainingKg:remaining,
      purposeMatch,pathwayOk,intensityOk,eligible,reasons:lineReasons
    };
  });
  const availableForDemandKg=sum(lines.filter(l=>l.eligible).map(l=>l.remainingKg),'该需求可取得结转量');
  const poolAvailableKg=sum(lines.map(l=>l.remainingKg),'结转池剩余');
  return {
    id:carry.id,status:carry.status,sourceMonth:carry.sourceMonth,targetMonth:carry.targetMonth,
    authorizingAgreement:carry.agreement,carryPurpose:carry.purpose,deadline:carry.deadline,
    kg:carry.kg,poolAvailableKg,eligible:reasons.length===0&&availableForDemandKg>0,
    availableForDemandKg,reasons:reasons.sort(ordered),lines
  };
}

/** 某需求面对的全部结转候选（不含权限校验，供看板复用） */
export function carryOptionsForDemand(state:State,demandId:string){
  const {demand}=present(state.demands,demandId);
  const agreement=agreementFor(state,demand.agreement,demand.station,demand.month);
  const carries=[...state.carryovers.values()]
    .map(entry=>entry.carryover)
    .filter(c=>c.station===demand.station&&c.targetMonth===demand.month)
    .sort((a,b)=>ordered(a.id,b.id));
  const options=carries.map(c=>carryOptionForDemand(state,c,agreement.purpose,agreement.pathways,agreement.maxIntensity));
  return {demand,agreement,options};
}

/** 某一次月申请面对的全部结转候选：不同用途申请各自的准入与可得量 */
export function carryCandidates(state:State,user:Actor,demandId:string){
  const {demand}=present(state.demands,demandId);
  permissions(user,['planner','administrator','reviewer','finance'],demand.station);
  const {agreement,options}=carryOptionsForDemand(state,demandId);
  return {
    demand:demand.id,
    agreement:agreement.id,
    customer:present(state.agreements,agreement.id).customer,
    purpose:agreement.purpose,
    station:demand.station,
    month:demand.month,
    deadlineNote:'结转量只可划拨给与原约定同一用途且满足来源条件的申请',
    carries:options
  };
}

/** 站点次月看板：本地来源余量与两个不同用途候选各自的结转处境 */
export function carryBoard(state:State,user:Actor,station:string,month:string){
  permissions(user,['administrator','planner','reviewer','finance'],station);
  stationOf(state,station);
  const targetCarries=[...state.carryovers.values()]
    .map(e=>e.carryover)
    .filter(c=>c.station===station&&c.targetMonth===month)
    .sort((a,b)=>ordered(a.id,b.id))
    .map(c=>({
      id:c.id,status:c.status,sourceMonth:c.sourceMonth,targetMonth:c.targetMonth,
      agreement:c.agreement,purpose:c.purpose,deadline:c.deadline,kg:c.kg,
      ...carryUsage(state,c),
      differences:carryDifferences(state,c)
    }));
  const sourceCarries=[...state.carryovers.values()]
    .map(e=>e.carryover)
    .filter(c=>c.station===station&&c.sourceMonth===month)
    .sort((a,b)=>ordered(a.id,b.id))
    .map(c=>({id:c.id,status:c.status,targetMonth:c.targetMonth,kg:c.kg,...carryUsage(state,c)}));
  const demands=[...state.demands.values()]
    .filter(({demand})=>demand.station===station&&demand.month===month)
    .sort((a,b)=>ordered(a.demand.id,b.demand.id))
    .map(({demand})=>{
      const agreement=present(state.agreements,demand.agreement);
      const local=candidateSummary(state,demand.id);
      const carry=carryOptionsForDemand(state,demand.id);
      return {
        demand:demand.id,
        agreement:agreement.id,
        customer:agreement.customer,
        purpose:agreement.purpose,
        requestedKg:demand.kg,
        balance:{reservedKg:local.current.reservedKg,claimedKg:local.current.claimedKg,freeKg:local.current.freeKg},
        localAvailableKg:local.pool,
        localRows:local.rows.map(row=>({batch:row.batch,availableKg:row.available,freeKg:row.freeKg,reasons:row.reasons})),
        carryOptions:carry.options
      };
    });
  return {station,month,targetCarries,sourceCarries,demands};
}

/** 财务证据包使用的结转决定链（确认 + 撤销/过期）与待核差额 */
export function carryEvidence(state:State,carryId:string){
  const carry=present(state.carryovers,carryId).carryover;
  return {
    id:carry.id,
    station:carry.station,
    sourceMonth:carry.sourceMonth,
    targetMonth:carry.targetMonth,
    agreement:carry.agreement,
    purpose:carry.purpose,
    deadline:carry.deadline,
    kg:carry.kg,
    status:carry.status,
    registered:{at:carry.registeredAt,by:carry.registeredBy,memo:carry.memo},
    confirmed:carry.confirmed,
    revoked:carry.revoked,
    expired:carry.expired,
    lines:sourceLinesView(state,carry),
    usage:carryUsage(state,carry),
    differences:carryDifferences(state,carry)
  };
}
