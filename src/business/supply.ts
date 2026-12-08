import {absent,day,fields,integer,label,ordered,period,present,ref,requireValue,selected,sum} from '../core/input.js';
import {ensureOpen,permissions,stationOf} from './directory.js';
import {pathways,type Batch,type BatchEntry,type CarryStatus,type Certificate,type Check,type Context,type Event,type Intake,type State} from './model.js';

export function measures(entry:BatchEntry){
  return {
    accepted:sum(entry.intakes.map(r=>r.acceptedKg),'已签收量'),
    held:sum(entry.intakes.map(r=>r.heldKg),'暂挂量')
  };
}

export function instructBatch(state:State,{actor}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','station','supplier','supplierLot','pathway','sourceRef','expectedKg','month']);
  const value:Batch={
    id:ref(v.id,'供给批次'),
    station:ref(v.station,'站点'),
    supplier:ref(v.supplier,'供应商'),
    supplierLot:ref(v.supplierLot,'供应商批号'),
    pathway:selected(v.pathway,pathways,'来源路线'),
    sourceRef:label(v.sourceRef,'采购凭据'),
    expectedKg:integer(v.expectedKg,1,100_000_000,'计划签收量'),
    month:period(v.month)
  };
  permissions(actor,['receiving'],value.station);
  const station=stationOf(state,value.station);
  ensureOpen(state,value.station,value.month);
  requireValue(value.month>=station.opened.slice(0,7),'station-month','供给月份早于开站');
  absent(state.batches,value.id);
  requireValue(![...state.batches.values()].some(({batch})=>batch.supplier===value.supplier&&
    batch.supplierLot===value.supplierLot),'supplier-lot','该供应商批次已在站点登记',409);
  return [{type:'batch-instructed',value}];
}

export function recordIntake(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','batch','day','acceptedKg','heldKg','ticket']);
  const entry=present(state.batches,ref(v.batch,'供给批次'));
  const {batch}=entry;
  permissions(actor,['receiving'],batch.station);
  ensureOpen(state,batch.station,batch.month);
  const station=stationOf(state,batch.station);
  const value:Intake={
    id:ref(v.id,'签收编号'),
    batch:batch.id,
    station:batch.station,
    day:day(v.day),
    acceptedKg:integer(v.acceptedKg,0,batch.expectedKg,'签收量'),
    heldKg:integer(v.heldKg,0,batch.expectedKg,'暂挂量'),
    ticket:label(v.ticket,'磅单')
  };
  requireValue(!entry.certificate,'intake-frozen','证书登记后签收已冻结',409);
  requireValue(value.day.slice(0,7)===batch.month&&value.day>=station.opened&&value.day<=at.slice(0,10),
    'intake-date','签收日期须为已发生的本站业务日');
  requireValue(value.acceptedKg+value.heldKg>0,'intake-blank','至少有签收或暂挂数量');
  for (const other of state.batches.values()){
    requireValue(!other.intakes.some(i=>i.id===value.id||
      (i.station===value.station&&i.ticket===value.ticket)),'intake-duplicate','签收编号或本站磅单已用',409);
  }
  const {accepted,held}=measures(entry);
  requireValue(accepted+held+value.acceptedKg+value.heldKg<=batch.expectedKg,
    'intake-quantity','签收和暂挂累计超过采购计划',409);
  return [{type:'intake-recorded',value}];
}

export function fileCertificate(state:State,{actor}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','batch','issuer','externalId','serial','acceptedKg','intensity','method','evidence']);
  const batch=present(state.batches,ref(v.batch,'供给批次'));
  permissions(actor,['receiving'],batch.batch.station);
  ensureOpen(state,batch.batch.station,batch.batch.month);
  const value:Certificate={
    id:ref(v.id,'证书编号'),batch:batch.batch.id,
    issuer:ref(v.issuer,'出证人'),
    externalId:ref(v.externalId,'外部编号'),
    serial:ref(v.serial,'单据流水号'),
    acceptedKg:integer(v.acceptedKg,1,batch.batch.expectedKg,'证书认可量'),
    intensity:integer(v.intensity,0,1_000_000,'合成强度指标'),
    method:ref(v.method,'核算依据'),
    evidence:label(v.evidence,'证明材料索引',400)
  };
  absent(state.certificates,value.id);
  requireValue(batch.certificate===null,'certificate-exists','本批次已有证书',409);
  for (const other of state.certificates.values()){
    requireValue(!(other.source.issuer===value.issuer&&other.source.externalId===value.externalId)&&
      other.source.serial!==value.serial,'certificate-dup','外部证书或流水号已经登记',409);
  }
  requireValue(value.acceptedKg<=measures(batch).accepted,'certificate-quantity',
    '证书认可量不得超过实际签收量',409);
  return [{type:'certificate-filed',value}];
}

export function checkCertificate(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['certificate','outcome','note']);
  const entry=present(state.certificates,ref(v.certificate,'证书编号'));
  const batch=present(state.batches,entry.source.batch).batch;
  permissions(actor,['reviewer'],batch.station);
  ensureOpen(state,batch.station,batch.month);
  requireValue(!entry.check&&entry.filedBy!==actor.id,'certificate-check',
    '证书已经复核或操作者是原登记者',409);
  const value:Check={
    signer:actor.id,
    at,
    outcome:selected(v.outcome,['approve','reject'],'复核结果'),
    note:label(v.note,'复核依据',400)
  };
  return [{type:'certificate-checked',certificate:entry.source.id,value}];
}

export function releaseBatch(state:State,{actor}:Context,raw:unknown):Event[]{
  const input=fields(raw,['batch']);
  const entry=present(state.batches,ref(input.batch,'供给批次'));
  permissions(actor,['receiving'],entry.batch.station);
  ensureOpen(state,entry.batch.station,entry.batch.month);
  requireValue(!entry.releasedCertificate&&entry.certificate,'release-state',
    '需要有效证书，并且只能发布一次',409);
  const proof=present(state.certificates,entry.certificate);
  requireValue(proof.check?.outcome==='approve','release-check',
    '证书要经审核员确认才可以发布',409);
  return [{type:'batch-released',batch:entry.batch.id,certificate:entry.certificate}];
}

export function supplyBalance(state:State,batch:string){
  const account=batchAccount(state,batch);
  // 保持既有七字段口径：结转划出通过 freeKg 收敛，结转链路的占用不重复计入
  return {
    certificate:account.certificate,
    acceptedKg:account.acceptedKg,
    heldKg:account.heldKg,
    releasedKg:account.releasedKg,
    reservedKg:account.reservedKg,
    claimedKg:account.claimedKg,
    freeKg:account.freeKg
  };
}

export interface CarryBatchBucket {
  carryover:string;
  status:CarryStatus;
  lineKg:number;
  /** 结转份额内仍处于有效预约（未发）的量 */
  reservedKg:number;
  /** 结转份额内已经发放凭证的量 */
  claimedKg:number;
  /** 结转份额内尚未被预约或发放的量 */
  availableKg:number;
  /** 撤销后退出占用的未发量 */
  exitedKg:number;
  /** 过期归零的未发量 */
  zeroedKg:number;
}

export interface BatchAccount {
  certificate:Certificate|null;
  acceptedKg:number;
  heldKg:number;
  releasedKg:number;
  /** 原月常规占用：非结转链路、未发放的有效预约 */
  reservedKg:number;
  /** 原月常规已发凭证（不含结转链路） */
  claimedKg:number;
  /** 已确认结转在原批次上锁定的份额 */
  carryOutKg:number;
  carryReservedKg:number;
  carryClaimedKg:number;
  carryAvailableKg:number;
  /** 撤销/过期结转下仍然保留的已发凭证量（当时事实） */
  terminalClaimedKg:number;
  revokedExitedKg:number;
  expiredZeroedKg:number;
  freeKg:number;
  carryBuckets:CarryBatchBucket[];
}

/**
 * 批次权益的完整 disposition。证书发布量 R 在任一时刻恰好拆分为：
 * 常规未发占用 reserved、常规已发 claimed、已确认结转锁定 carryOut、
 * 终结结转（撤销/过期）下保留的已发 terminalClaimed、
 * 撤销退出 revokedExited、过期归零 expiredZeroed 与可用 free。
 * 结转链路的预约/发放是 carryOut 内部的子状态，不再从批次余量重复扣减。
 */
export function batchAccount(state:State,batch:string):BatchAccount{
  const entry=present(state.batches,batch);
  const certificate=entry.releasedCertificate?present(state.certificates,entry.releasedCertificate).source:null;
  let reservedKg=0;
  let claimedKg=0;
  for (const hold of state.allocations.values()){
    if (hold.releasedNote!==null) continue;
    const line=hold.allocation.items.find(item=>item.batch===batch);
    if (!line) continue;
    requireValue(line.certificate===certificate?.id,'balance-certificate','分配和签收证书不一致',500);
    if (hold.allocation.carryover) continue;
    if (hold.claim) claimedKg+=line.kg;
    else reservedKg+=line.kg;
  }
  let carryOutKg=0;
  let carryReservedKg=0;
  let carryClaimedKg=0;
  let carryAvailableKg=0;
  let terminalClaimedKg=0;
  let revokedExitedKg=0;
  let expiredZeroedKg=0;
  const carryBuckets:CarryBatchBucket[]=[];
  for (const entryCarry of state.carryovers.values()){
    const carry=entryCarry.carryover;
    const line=carry.lines.find(item=>item.batch===batch);
    if (!line) continue;
    let insideReserved=0;
    let insideClaimed=0;
    for (const hold of state.allocations.values()){
      if (hold.allocation.carryover!==carry.id||hold.releasedNote!==null) continue;
      const item=hold.allocation.items.find(row=>row.batch===batch);
      if (!item) continue;
      requireValue(item.certificate===line.certificate,'balance-certificate','结转分配和结转来源证书不一致',500);
      if (hold.claim) insideClaimed+=item.kg;
      else insideReserved+=item.kg;
    }
    const used=insideReserved+insideClaimed;
    requireValue(used<=line.kg,'carry-balance','结转链路分配超过已核对结转份额',500);
    const bucket:CarryBatchBucket={
      carryover:carry.id,status:carry.status,lineKg:line.kg,
      reservedKg:insideReserved,claimedKg:insideClaimed,availableKg:line.kg-used,
      exitedKg:0,zeroedKg:0
    };
    if (carry.status==='confirmed'){
      carryOutKg+=line.kg;
      carryReservedKg+=insideReserved;
      carryClaimedKg+=insideClaimed;
      carryAvailableKg+=line.kg-used;
    } else if (carry.status==='revoked'){
      terminalClaimedKg+=insideClaimed;
      bucket.exitedKg=line.kg-insideClaimed;
      revokedExitedKg+=line.kg-insideClaimed;
    } else if (carry.status==='expired'){
      terminalClaimedKg+=insideClaimed;
      bucket.zeroedKg=line.kg-insideClaimed;
      expiredZeroedKg+=line.kg-insideClaimed;
    }
    carryBuckets.push(bucket);
  }
  const {accepted,held}=measures(entry);
  const releasedKg=certificate?.acceptedKg??0;
  const committed=reservedKg+claimedKg+carryOutKg+terminalClaimedKg+revokedExitedKg+expiredZeroedKg;
  const freeKg=releasedKg-committed;
  requireValue(freeKg>=0,'balance-negative','批次权益账为负',500);
  return {
    certificate,acceptedKg:accepted,heldKg:held,releasedKg,
    reservedKg,claimedKg,carryOutKg,carryReservedKg,carryClaimedKg,carryAvailableKg,
    terminalClaimedKg,revokedExitedKg,expiredZeroedKg,freeKg,
    carryBuckets:carryBuckets.sort((a,b)=>ordered(a.carryover,b.carryover))
  };
}
