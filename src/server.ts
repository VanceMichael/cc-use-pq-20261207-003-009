import {resolve} from 'node:path';
import {Journal} from './journal/storage.js';
import {loadAccounts} from './http/auth.js';
import {service} from './http/service.js';
import {integer,pattern} from './core/input.js';

const environment=process.env;
const port=integer(Number(environment.PORT??'8080'),1,65535,'监听端口');
const host=pattern(environment.HOST??'127.0.0.1',/^[a-zA-Z0-9.:_-]+$/,'监听地址');
const data=resolve(environment.JOURNAL_PATH??'var/office.sqlite');
const accountsPath=resolve(environment.OPERATOR_FILE??'fixtures/operators.json');
const users=loadAccounts(accountsPath);
const journal=new Journal(data);
const server=service(journal,users);
server.on('error',error=>{
  console.error('服务启动失败',error.message);
  journal.close();
  process.exitCode=1;
});
server.listen(port,host,()=>{
  process.stdout.write(JSON.stringify({status:'ready',address:host,port})+'\n');
});
function close(){
  server.close(error=>{
    if (error) console.error(error.message);
    journal.close();
    process.exitCode=error?1:0;
  });
}
process.once('SIGTERM',close);
process.once('SIGINT',close);
