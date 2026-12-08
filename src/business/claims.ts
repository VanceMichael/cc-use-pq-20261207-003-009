import {absent,distinct,fields,integer,label,period,present,product,ref,requireValue,sum,vector} from '../core/input.js';
import {agreementFor,ensureOpen,permissions} from './directory.js';
import type {Allocation,Claim,Context,Demand,Event,State} from './model.js';
import {supplyBalance} from './supply.js';

export function demandBalance(state:State,id:string){
  const {demand}=present(state.demands,id);
  let reservedKg=0;
  let claimedKg=0;
  for (const entry of state.allocations.values()){
    if (entry.allocation.demand!==id||entry.releasedNote) continue;
    if (entry.claim) claimedKg+=entry.allocation.kg;
    else reservedKg+=entry.allocation.kg;
  }
  const freeKg=demand.kg-reservedKg-claimedKg;
  requireValue(freeKg>=0,'demand-negative','需求剩余变为负数',500);
  return {reservedKg,claimedKg,freeKg};
}

export function placeDemand(state:State,{actor}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','agreement','station','month','kg','memo']);
  const value:Demand={
    id:ref(v.id,'需求号'),
    agreement:ref(v.agreement,'协议号'),
    station:ref(v.station,'作业站点'),
    month:period(v.month),
    kg:integer(v.kg,1,100_000_000,'申请量'),
    memo:label(v.memo,'用途说明',400)
  };
  const agreement=agreementFor(state,value.agreement,value.station,value.month);
  permissions(actor,['client','planner'],value.station,agreement.customer);
  ensureOpen(state,value.station,value.month);
  absent(state.demands,value.id);
  const prior=[...state.demands.values()].filter(({demand})=>demand.agreement===value.agreement&&demand.month===value.month);
  const used=sum(prior.map(x=>x.demand.kg),'协议申请量');
  requireValue(used+value.kg<=agreement.maxKilograms,'demand-quota','该协议月份申请量超过上限',409);
  return [{type:'demand-placed',value}];
}

export function reserve(state:State,{actor}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','demand','items']);
  const id=ref(v.id,'占用编号');
  absent(state.allocations,id);
  const {demand}=present(state.demands,ref(v.demand,'需求号'));
  permissions(actor,['planner'],demand.station);
  ensureOpen(state,demand.station,demand.month);
  const agreement=agreementFor(state,demand.agreement,demand.station,demand.month);
  const lines=distinct(vector(v.items,1,100,value=>{
    const item=fields(value,['batch','kg']);
    return {batch:ref(item.batch,'供给批次'),kg:integer(item.kg,1,100_000_000,'本次占用')};
  }),item=>item.batch);
  const kg=sum(lines.map(line=>line.kg),'占用量');
  requireValue(kg<=demandBalance(state,demand.id).freeKg,'demand-covered','占用量超过该需求当前未分配量',409);
  const items=lines.map(line=>{
    const {batch,intakes}=present(state.batches,line.batch);
    requireValue(batch.station===demand.station&&batch.month===demand.month,
      'supply-scope','批次须与需求在相同站点与月份');
    requireValue(agreement.pathways.includes(batch.pathway),'supply-path','协议不接受该来源路线');
    const balance=supplyBalance(state,batch.id);
    const proof=balance.certificate;
    requireValue(proof&&line.kg<=balance.freeKg,'supply-capacity','没有已发布额度或可用量不足',409);
    requireValue(proof.intensity<=agreement.maxIntensity,'supply-intensity','该证明的强度超过协议阈值');
    const weightInWindow=sum(intakes.filter(i=>i.day>=agreement.validFrom&&i.day<=agreement.validThrough)
      .map(i=>i.acceptedKg),'协议期间签收量');
    requireValue(weightInWindow>=balance.acceptedKg,'supply-days',
      '本站基础协议只分配全部签收日在有效期内的批次');
    return {...line,certificate:proof.id};
  });
  const value:Allocation={id,demand:demand.id,station:demand.station,kg,items};
  return [{type:'allocation-reserved',value}];
}

export function release(state:State,{actor}:Context,raw:unknown):Event[]{
  const v=fields(raw,['allocation','note']);
  const id=ref(v.allocation,'占用编号');
  const current=present(state.allocations,id);
  permissions(actor,['planner'],current.allocation.station);
  const {demand}=present(state.demands,current.allocation.demand);
  ensureOpen(state,demand.station,demand.month);
  requireValue(!current.claim&&current.releasedNote===null,'allocate-release',
    '已发放或已释放的占用不能再次释放',409);
  return [{type:'allocation-released',allocation:id,note:label(v.note,'释放原因',400)}];
}

export function issueClaim(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','allocation']);
  const id=ref(v.id,'凭证号');
  absent(state.claims,id);
  const hold=present(state.allocations,ref(v.allocation,'占用编号'));
  const {allocation}=hold;
  permissions(actor,['reviewer'],allocation.station);
  const {demand}=present(state.demands,allocation.demand);
  ensureOpen(state,demand.station,demand.month);
  const agreement=agreementFor(state,demand.agreement,demand.station,demand.month);
  requireValue(!hold.claim&&hold.releasedNote===null,'claim-state','待确认的有效占用才可发放',409);
  requireValue(hold.by!==actor.id,'claim-owner','发放与占用需要不同的经办角色',403);
  if (allocation.carryover){
    const carry=present(state.carryovers,allocation.carryover).carryover;
    requireValue(carry.status==='confirmed','carry-state','结转确认已撤销或过期，不能据此发放凭证',409);
    requireValue(at.slice(0,10)<=carry.deadline,'carry-deadline','已超过结转划拨截止日，不能发放',409);
  }
  const lines=allocation.items.map(item=>{
    const current=present(state.certificates,item.certificate);
    requireValue(current.check?.outcome==='approve','claim-proof','证书尚未复核',409);
    return {...item,intensity:current.source.intensity,method:current.source.method,evidence:current.source.evidence};
  });
  const value:Claim={
    id,allocation:allocation.id,demand:demand.id,station:demand.station,month:demand.month,
    agreement:agreement.id,customer:agreement.customer,purpose:agreement.purpose,
    kg:allocation.kg,centsPerKilogram:agreement.centsPerKilogram,
    dueCents:product(allocation.kg,agreement.centsPerKilogram,'权益费用'),lines,
    ...(allocation.carryover?{carryover:allocation.carryover}:{})
  };
  return [{type:'claim-issued',value}];
}
