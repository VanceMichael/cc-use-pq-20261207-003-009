import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {Fault,fields,requireValue} from '../core/input.js';
import type {Journal} from '../journal/storage.js';
import type {Accounts} from './auth.js';
import {query} from './queries.js';
import {parseParts,queryKeys,readBody,send,urlFor} from './transport.js';

export function service(journal:Journal,accounts:Accounts,log:(message:string)=>void=console.error){
  const server=createServer({requestTimeout:15000,headersTimeout:10000},(request,response)=>{
    void requestHandler(request,response).catch(error=>{
      if (response.destroyed||response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof Fault){
        send(response,error.status,{error:error.code,message:error.message});
      } else {
        log(error instanceof Error?error.message:String(error));
        send(response,500,{error:'internal',message:'无法处理该请求'});
      }
    });
  });

  async function requestHandler(request:IncomingMessage,response:ServerResponse){
    const url=urlFor(request);
    const method=request.method;
    if (method==='GET'&&url.pathname==='/health'){
      const info=journal.read((_state,version)=>({status:'ok',version}));
      send(response,200,info);
      return;
    }
    if (method==='GET'&&url.pathname==='/'){
      send(response,200,{service:'航空燃料权益台账',api:'/v1'});
      return;
    }
    const user=accounts.authenticate(request.headers.authorization);
    if (method==='POST'&&url.pathname==='/v1/commands'){
      queryKeys(url,[]);
      const input=fields(await readBody(request),['name','body'],['expectedVersion']);
      const result=journal.commit(user,request.headers['idempotency-key'],input.expectedVersion,
        {name:input.name,body:input.body});
      send(response,result.repeated?200:201,result);
      return;
    }
    requireValue(method==='GET','method','接口仅接受已声明的方法',405);
    const parts=parseParts(url);
    const result=journal.read((state,version,history)=>({version,data:query(state,user,parts,url,history)}));
    send(response,200,result);
  }
  return server;
}
