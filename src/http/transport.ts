import type {IncomingMessage,ServerResponse} from 'node:http';
import {TextDecoder} from 'node:util';
import {Fault,requireValue} from '../core/input.js';

const maximum=128*1024;

export async function readBody(request:IncomingMessage):Promise<unknown>{
  requireValue(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type']??''),
    'content-type','请求内容应为 UTF-8 JSON',415);
  const expected=request.headers['content-length'];
  if (expected!==undefined){
    requireValue(/^\d+$/.test(expected)&&Number(expected)<=maximum,'large-body','请求超出大小限制',413);
  }
  const data:Buffer[]=[];
  let size=0;
  for await (const chunk of request.iterator({destroyOnReturn:false})){
    const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    size+=bytes.length;
    if (size>maximum){
      request.resume();
      throw new Fault('large-body','请求超出大小限制',413);
    }
    data.push(bytes);
  }
  requireValue(size>0,'empty','请求体为空',400);
  try {
    const decoder=new TextDecoder('utf-8',{fatal:true});
    return JSON.parse(decoder.decode(Buffer.concat(data,size))) as unknown;
  } catch {
    throw new Fault('invalid-json','请求不是有效 UTF-8 JSON',400);
  }
}

export function send(response:ServerResponse,status:number,value:unknown){
  const body=JSON.stringify(value);
  response.writeHead(status,{
    'content-type':'application/json; charset=utf-8',
    'content-length':Buffer.byteLength(body),
    'cache-control':'no-store',
    'x-content-type-options':'nosniff'
  });
  response.end(body);
}

export function urlFor(request:IncomingMessage){
  const path=request.url;
  requireValue(typeof path==='string'&&path.startsWith('/')&&!path.startsWith('//')&&path.length<=4096,
    'request-target','地址无效',400);
  try {
    return new URL(path,'http://localhost');
  } catch {
    throw new Fault('request-target','地址无效',400);
  }
}

export function parseParts(url:URL){
  try {
    return url.pathname.split('/').slice(1).map(decodeURIComponent);
  } catch {
    throw new Fault('url-encoding','地址编码有误',400);
  }
}

export function parameter(url:URL,name:string){
  const values=url.searchParams.getAll(name);
  requireValue(values.length===1,'query-param','查询参数必须出现一次：'+name,400);
  return values[0];
}

export function queryKeys(url:URL,names:string[]){
  for (const name of url.searchParams.keys()){
    requireValue(names.includes(name),'query-param','查询参数未知：'+name,400);
  }
}
