import {absent,fields,integer,label,period,day,present,ref,requireValue,distinct,sum,vector} from '../core/input.js';
import {agreementFor,ensureOpen,permissions,stationOf} from './directory.js';
import {batchAccount} from './supply.js';
import {demandBalance} from './claims.js';
import type {
  CarryDecision,CarryLine,Carryover,Context,Event,State,
  Agreement,Allocation
} from './model.js';

/** 业务月按自然月接续：2026-04 的后一业务月是 2026-05，12 月跨年 */
export function nextMonth(month:string):string{
  const [year,mon]=month.split('-').map(Number);
  if (mon===12) return `${year+1}-01`;
  return `${year}-${String(mon+1).padStart(2,'0')}`;
}

interface RawLine {batch:string;kg:number}

function parseLines(raw:unknown):RawLine[]{
  return distinct(vector(raw,1,100,value=>{
    const item=fields(value,['batch','kg']);
    return {batch:ref(item.batch,'来源批次'),kg:integer(item.kg,1,100_000_000,'结转量')};
  }),item=>item.batch);
}

/**
 * 按原约定核对一条结转来源：证书须已复核发布，路线/强度/签收窗口与协议相容，
 * 且量不超过该批次当前未被任何占用与结转锁定的余量。
 * 返回带证书号的正式来源行。
 */
function checkSourceLine(
  state:State,
  line:RawLine,
  station:string,
  sourceMonth:string,
  agreement:Agreement,
  expectedCertificate?:string
):CarryLine{
  const batchEntry=present(state.batches,line.batch);
  const {batch,intakes}=batchEntry;
  requireValue(batch.station===station&&batch.month===sourceMonth,
    'carry-scope','结转来源批次须属于原站点与原业务月',409);
  const certificateId=batchEntry.releasedCertificate;
  const certEntry=certificateId?present(state.certificates,certificateId):null;
  requireValue(certEntry&&certEntry.check?.outcome==='approve',
    'carry-certificate','只有经审核员复核批准并发布的证书权益可以结转',409);
  if (expectedCertificate!==undefined){
    requireValue(certificateId===expectedCertificate&&line.batch===batchEntry.batch.id,
      'carry-source-changed','结转来源证书与已核对份额不一致',500);
  }
  requireValue(agreement.pathways.includes(batch.pathway),
    'carry-pathway','原约定不接受该来源路线，不能结转',409);
  requireValue(certEntry.source.intensity<=agreement.maxIntensity,
    'carry-intensity','证书合成强度超过原约定阈值',409);
  const weightInWindow=sum(intakes.filter(i=>i.day>=agreement.validFrom&&i.day<=agreement.validThrough)
    .map(i=>i.acceptedKg),'协议期间签收量');
  const account=batchAccount(state,line.batch);
  requireValue(weightInWindow>=account.acceptedKg,
    'carry-days','原约定只接续全部签收日都在协议有效期内的批次',409);
  requireValue(line.kg<=account.freeKg,
    'carry-capacity','结转量超过来源批次当前未占用余量',409);
  return {batch:batch.id,certificate:certEntry.source.id,kg:line.kg};
}

export function registerCarryover(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','station','sourceMonth','targetMonth','agreement','deadline','lines'],['memo']);
  const station=ref(v.station,'站点');
  permissions(actor,['planner'],station);
  stationOf(state,station);
  const id=ref(v.id,'结转单号');
  absent(state.carryovers,id);
  const sourceMonth=period(v.sourceMonth);
  const targetMonth=period(v.targetMonth);
  requireValue(targetMonth===nextMonth(sourceMonth),'carry-month',
    '结转目标月必须是原月的后一业务月',409);
  const deadline=day(v.deadline);
  requireValue(deadline.slice(0,7)===targetMonth,'carry-deadline-month',
    '划拨截止日必须明确落在目标业务月内',409);
  requireValue(deadline>=at.slice(0,10),'carry-deadline-past','划拨截止日不能早于办理日',409);
  const agreementId=ref(v.agreement,'约定编号');
  const agreement=agreementFor(state,agreementId,station,sourceMonth);
  requireValue(agreement.validFrom.slice(0,7)<=targetMonth&&
    targetMonth<=agreement.validThrough.slice(0,7),
    'carry-agreement-window','原约定有效期不覆盖目标业务月，该量不能接续',409);
  const memo=v.memo===undefined?'':label(v.memo,'结转说明',400);
  const rawLines=parseLines(v.lines);
  const lines=rawLines.map(line=>checkSourceLine(state,line,station,sourceMonth,agreement));
  const kg=sum(lines.map(line=>line.kg),'结转量');
  const value:Carryover={
    id,station,sourceMonth,targetMonth,agreement:agreement.id,purpose:agreement.purpose,
    deadline,memo,lines,kg,registeredAt:at,registeredBy:actor.id,
    status:'registered',confirmed:null,revoked:null,expired:null
  };
  return [{type:'carryover-registered',value}];
}

export function confirmCarryover(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['carryover','note']);
  const id=ref(v.carryover,'结转单号');
  const entry=present(state.carryovers,id);
  const carry=entry.carryover;
  permissions(actor,['reviewer'],carry.station);
  requireValue(carry.status==='registered','carry-state','只有待确认的结转单可以作出确认决定',409);
  requireValue(carry.registeredBy!==actor.id,'carry-owner','结转登记人与确认人不能为同一账号',403);
  const agreement=present(state.agreements,carry.agreement);
  // 确认是正式划出决定：按最新台账重新核对，任何条件不成立都不得确认
  for (const line of carry.lines){
    checkSourceLine(state,{batch:line.batch,kg:line.kg},carry.station,carry.sourceMonth,agreement,line.certificate);
  }
  const value:CarryDecision={signer:actor.id,at,note:label(v.note,'确认依据',400)};
  return [{type:'carryover-confirmed',carryover:id,value}];
}

/** 汇总一份结转单当前被次月占用/发放的情况 */
export function carryUsage(state:State,carry:Carryover){
  let reservedKg=0;
  let claimedKg=0;
  const allocations=[] as Array<{
    id:string;demand:string;kg:number;state:'reserved'|'issued'|'released';
    claim:string|null;releasedNote:string|null;items:Allocation['items'];
  }>;
  for (const entry of state.allocations.values()){
    const allocation=entry.allocation;
    if (allocation.carryover!==carry.id) continue;
    const row={
      id:allocation.id,demand:allocation.demand,kg:allocation.kg,
      state:(entry.releasedNote!==null?'released':entry.claim?'issued':'reserved') as
        'reserved'|'issued'|'released',
      claim:entry.claim,releasedNote:entry.releasedNote,items:allocation.items
    };
    allocations.push(row);
    if (entry.releasedNote!==null) continue;
    if (entry.claim) claimedKg+=allocation.kg;
    else reservedKg+=allocation.kg;
  }
  allocations.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  return {
    carriedKg:carry.kg,
    reservedKg,
    claimedKg,
    availableKg:carry.kg-reservedKg-claimedKg,
    allocations
  };
}

export function revokeCarryover(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['carryover','reason']);
  const id=ref(v.carryover,'结转单号');
  const entry=present(state.carryovers,id);
  const carry=entry.carryover;
  permissions(actor,['reviewer','finance'],carry.station);
  requireValue(carry.status==='confirmed','carry-state','只有已确认的结转确认可以撤销',409);
  ensureOpen(state,carry.station,carry.targetMonth);
  const reason=label(v.reason,'撤销原因',200);
  let issuedKg=0;
  const releases:Event[]=[];
  for (const hold of state.allocations.values()){
    const allocation=hold.allocation;
    if (allocation.carryover!==id) continue;
    if (hold.claim){
      // 已发给客户的凭证是当时已办理事实，保留不动，只列入待核差额
      issuedKg+=allocation.kg;
      continue;
    }
    if (hold.releasedNote!==null) continue;
    // 仍未发的占用（含已预约未发）随撤销退出占用
    releases.push({
      type:'allocation-released',allocation:allocation.id,
      note:`结转撤销 ${id}，未发部分退出占用：${reason}`
    });
  }
  const exitedKg=carry.kg-issuedKg;
  requireValue(exitedKg>=0,'carry-balance','撤销结转保留的已发量超过结转份额',500);
  const value:CarryDecision={signer:actor.id,at,note:reason};
  return [
    {type:'carryover-revoked',carryover:id,value,reason,exitedKg,issuedKg},
    ...releases
  ];
}

export function expireCarryover(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['carryover'],['note']);
  const id=ref(v.carryover,'结转单号');
  const entry=present(state.carryovers,id);
  const carry=entry.carryover;
  permissions(actor,['finance'],carry.station);
  requireValue(carry.status==='confirmed','carry-state','只有已确认且未终结的结转可以办理过期归零',409);
  requireValue(at.slice(0,10)>carry.deadline,'carry-deadline',
    '划拨截止日尚未结束，未用量不能归零',409);
  ensureOpen(state,carry.station,carry.targetMonth);
  const note=v.note===undefined
    ?`结转 ${id} 截止日 ${carry.deadline} 后未用量归零`
    :label(v.note,'归零说明',300);
  let issuedKg=0;
  const releases:Event[]=[];
  for (const hold of state.allocations.values()){
    const allocation=hold.allocation;
    if (allocation.carryover!==id) continue;
    if (hold.claim){ issuedKg+=allocation.kg; continue; }
    if (hold.releasedNote!==null) continue;
    releases.push({
      type:'allocation-released',allocation:allocation.id,
      note:`结转到期 ${id} 未用量归零：${note}`
    });
  }
  const expiredKg=carry.kg-issuedKg;
  requireValue(expiredKg>=0,'carry-balance','过期结转保留的已发量超过结转份额',500);
  const value:CarryDecision={signer:actor.id,at,note};
  return [
    {type:'carryover-expired',carryover:id,value,expiredKg},
    ...releases
  ];
}

export function reserveCarry(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','demand','carryover','items']);
  const id=ref(v.id,'占用编号');
  absent(state.allocations,id);
  const carryId=ref(v.carryover,'结转单号');
  const carry=present(state.carryovers,carryId).carryover;
  const {demand}=present(state.demands,ref(v.demand,'需求号'));
  permissions(actor,['planner'],demand.station);
  requireValue(demand.station===carry.station,'carry-station','结转单与申请不在同一站点',409);
  requireValue(demand.month===carry.targetMonth,'carry-month','结转量只能接续到结转单指定的目标业务月',409);
  requireValue(carry.status==='confirmed','carry-state','结转尚未确认或已经撤销、过期，不能划拨',409);
  requireValue(at.slice(0,10)<=carry.deadline,'carry-deadline','已超过该结转的划拨截止日',409);
  ensureOpen(state,demand.station,demand.month);
  const agreement=agreementFor(state,demand.agreement,demand.station,demand.month);
  // 用途相争时的硬门槛：只有原约定容许的同一用途可取得结转量
  requireValue(agreement.purpose===carry.purpose,'carry-purpose',
    `结转量只能接续到原约定容许的同一用途「${carry.purpose}」，本申请用途为「${agreement.purpose}」`,409);
  const rawLines=parseLines(v.items);
  const kg=sum(rawLines.map(line=>line.kg),'占用量');
  requireValue(kg<=demandBalance(state,demand.id).freeKg,'demand-covered',
    '占用量超过该需求当前未分配量',409);
  const items=rawLines.map(line=>{
    const source=carry.lines.find(candidate=>candidate.batch===line.batch);
    requireValue(source,'carry-source','占用批次不在结转明确来源清单中：'+line.batch,409);
    const batchEntry=present(state.batches,line.batch);
    const certEntry=present(state.certificates,source.certificate);
    requireValue(batchEntry.releasedCertificate===source.certificate&&
      certEntry.check?.outcome==='approve','carry-proof','结转来源证书未复核或已更换',409);
    requireValue(agreement.pathways.includes(batchEntry.batch.pathway),
      'supply-path','次月申请协议不接受该来源路线',409);
    requireValue(certEntry.source.intensity<=agreement.maxIntensity,
      'supply-intensity','来源证明强度超过次月申请协议阈值',409);
    const bucket=batchAccount(state,line.batch).carryBuckets.find(row=>row.carryover===carry.id);
    requireValue(bucket&&line.kg<=bucket.availableKg,'carry-capacity',
      '结转份额中该来源的可划拨量不足',409);
    return {batch:line.batch,certificate:source.certificate,kg:line.kg};
  });
  const value:Allocation={id,demand:demand.id,station:demand.station,kg,items,carryover:carry.id};
  return [{type:'allocation-reserved',value}];
}
