import {createHash} from 'node:crypto';
import {ordered,requireValue} from './input.js';

export function canonical(value:unknown):string{
  if (Array.isArray(value)){
    return '['+value.map(item=>canonical(item)).join(',')+']';
  }
  if (value&&typeof value==='object'){
    return '{'+Object.entries(value)
      .filter(([,item])=>item!==undefined)
      .sort(([a],[b])=>ordered(a,b))
      .map(([name,item])=>JSON.stringify(name)+':'+canonical(item))
      .join(',')+'}';
  }
  if (typeof value==='number'){
    requireValue(Number.isFinite(value),'json-number','JSON contains a non-finite number');
  }
  const encoded=JSON.stringify(value);
  requireValue(encoded!==undefined,'json-value','Unsupported JSON value');
  return encoded;
}

export function digest(value:unknown){
  return createHash('sha256').update(canonical(value)).digest('hex');
}
