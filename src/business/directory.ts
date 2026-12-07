import {absent,day,distinct,fields,integer,label,pattern,present,ref,requireValue,selected,vector} from '../core/input.js';
import {pathways,roles,uses,type Actor,type Agreement,type Context,type Event,type Role,type State,type Station} from './model.js';

export function actor(raw:unknown):Actor{
  const d=fields(raw,['id','role','station','customer']);
  const role=selected(d.role,roles,'角色');
  const station=d.station===null?null:ref(d.station,'站点');
  const customer=d.customer===null?null:ref(d.customer,'客户');
  if (role==='administrator'){
    requireValue(station===null&&customer===null,'actor-scope','管理员无需限定到站点或客户');
  } else if (role==='client'){
    requireValue(customer!==null&&station===null,'actor-scope','客户账号只绑定本机构');
  } else {
    requireValue(station!==null&&customer===null,'actor-scope','业务账号须绑定一个站点');
  }
  return {id:ref(d.id,'账号'),role,station,customer};
}

export function permissions(user:Actor,allowed:Role[],station?:string,customer?:string){
  requireValue(allowed.includes(user.role),'role','当前角色不能办理该操作',403);
  if (user.role==='client'){
    requireValue(customer===user.customer,'customer-scope','该客户记录不可见',403);
  } else if (user.role!=='administrator'&&station!==undefined){
    requireValue(station===user.station,'station-scope','该站点记录不可办理',403);
  }
}

export function stationOf(state:State,id:string):Station{
  return present(state.stations,id);
}

export function addStation(state:State,{actor}:Context,raw:unknown):Event[]{
  permissions(actor,['administrator']);
  const d=fields(raw,['id','name','opened','currency']);
  const station:Station={
    id:ref(d.id,'站点'),
    name:label(d.name,'站点名称'),
    opened:day(d.opened),
    currency:pattern(d.currency,/^[A-Z]{3}$/,'结算币种')
  };
  absent(state.stations,station.id);
  return [{type:'station-added',value:station}];
}

export function addAgreement(state:State,{actor}:Context,raw:unknown):Event[]{
  permissions(actor,['administrator']);
  const d=fields(raw,['id','customer','station','validFrom','validThrough','pathways',
    'purpose','maxKilograms','maxIntensity','centsPerKilogram']);
  const agreement:Agreement={
    id:ref(d.id,'协议'),
    customer:ref(d.customer,'客户'),
    station:ref(d.station,'站点'),
    validFrom:day(d.validFrom),
    validThrough:day(d.validThrough),
    pathways:distinct(vector(d.pathways,1,pathways.length,x=>selected(x,pathways,'来源路线')),x=>x),
    purpose:selected(d.purpose,uses,'权益用途'),
    maxKilograms:integer(d.maxKilograms,1,100_000_000,'月配额'),
    maxIntensity:integer(d.maxIntensity,0,1_000_000,'最大强度'),
    centsPerKilogram:integer(d.centsPerKilogram,0,1_000_000,'每千克费用分值')
  };
  const station=stationOf(state,agreement.station);
  absent(state.agreements,agreement.id);
  requireValue(agreement.validFrom>=station.opened&&agreement.validFrom<=agreement.validThrough,
    'agreement-date','协议期间不能早于开站或结束早于开始');
  return [{type:'agreement-added',value:agreement}];
}

export function agreementFor(state:State,id:string,station:string,month:string){
  const entry=present(state.agreements,id);
  requireValue(entry.station===station,'agreement-station','协议仅适用于签约站点');
  requireValue(entry.validFrom.slice(0,7)<=month&&month<=entry.validThrough.slice(0,7),
    'agreement-period','协议和该业务月份没有重叠');
  return entry;
}

export function ensureOpen(state:State,station:string,month:string){
  requireValue(![...state.statements.values()].some(entry=>
    entry.statement.station===station&&entry.statement.month===month
  ),'period-closed','该站点月份已出具账单',409);
}
