export class Fault extends Error {
  constructor(readonly code:string,message:string,readonly status=422) {
    super(message);
  }
}

export function requireValue(condition:unknown,code:string,message:string,status=422):asserts condition {
  if (!condition) throw new Fault(code,message,status);
}

export function object(raw:unknown){
  requireValue(raw!==null&&typeof raw==='object'&&!Array.isArray(raw),'object','输入必须为对象');
  return raw as Record<string,unknown>;
}

export function fields(raw:unknown,required:readonly string[],optional:readonly string[]=[]){
  const input=object(raw);
  for (const key of Object.keys(input)){
    requireValue(required.includes(key)||optional.includes(key),'field','字段不支持：'+key);
  }
  for (const key of required){
    requireValue(Object.hasOwn(input,key),'missing','缺少字段：'+key);
  }
  return input;
}

export function label(raw:unknown,field:string,length=120){
  requireValue(typeof raw==='string'&&raw.trim().length>0&&raw.length<=length&&!/[\x00-\x1f\x7f]/.test(raw),
    'text','填写有效的文本：'+field);
  return raw.trim();
}

export function ref(raw:unknown,field:string){
  requireValue(typeof raw==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(raw),'ref','填写有效编号：'+field);
  return raw;
}

export function pattern(raw:unknown,regex:RegExp,field:string){
  requireValue(typeof raw==='string'&&regex.test(raw),'format','格式错误：'+field);
  return raw;
}

export function integer(raw:unknown,from:number,through:number,field:string){
  requireValue(typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>=from&&raw<=through,
    'integer','数值范围错误：'+field);
  return raw;
}

export function selected<T extends string>(raw:unknown,choices:readonly T[],field:string):T{
  requireValue(choices.some(x=>x===raw),'choice','不支持的选项：'+field);
  return raw as T;
}

export function vector<T>(raw:unknown,min:number,max:number,read:(x:unknown)=>T):T[]{
  requireValue(Array.isArray(raw)&&raw.length>=min&&raw.length<=max,'vector','明细数量超出允许范围');
  return raw.map(read);
}

export function distinct<T>(rows:T[],key:(row:T)=>string){
  const keys=new Set<string>();
  for (const row of rows){
    const id=key(row);
    requireValue(!keys.has(id),'repeated','明细重复：'+id);
    keys.add(id);
  }
  return rows;
}

export function absent<T>(entries:ReadonlyMap<string,T>,id:string){
  requireValue(!entries.has(id),'exists','该编号已存在：'+id,409);
}

export function present<T>(entries:ReadonlyMap<string,T>,id:string){
  const row=entries.get(id);
  requireValue(row!==undefined,'not-found','找不到记录：'+id,404);
  return row;
}

export function period(raw:unknown){
  return pattern(raw,/^20\d\d-(?:0[1-9]|1[0-2])$/,'作业月份');
}

export function day(raw:unknown){
  const value=pattern(raw,/^20\d\d-\d\d-\d\d$/,'日期');
  const date=new Date(value+'T00:00:00Z');
  requireValue(Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value,'date','日期不存在');
  return value;
}

export function isoTime(raw:unknown){
  const value=pattern(raw,/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,'登记时刻');
  const date=new Date(value);
  requireValue(Number.isFinite(date.valueOf())&&date.toISOString()===value,'time','登记时刻无效');
  return value;
}

export function ordered(a:string,b:string){
  return a<b?-1:a>b?1:0;
}

export function sum(values:Iterable<number>,field:string){
  let total=0;
  for (const value of values){
    total+=value;
    requireValue(Number.isSafeInteger(total),'overflow','合计超出表示上限：'+field);
  }
  return total;
}

export function product(left:number,right:number,field:string){
  const total=left*right;
  requireValue(Number.isSafeInteger(total),'overflow','乘积超出表示上限：'+field);
  return total;
}
