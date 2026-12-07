import {addAgreement,addStation} from './directory.js';
import {checkCertificate,fileCertificate,instructBatch,recordIntake,releaseBatch} from './supply.js';
import {issueClaim,placeDemand,release,reserve} from './claims.js';
import {dispatchStatement,issueStatement,receiveStatement} from './settlement.js';
import {addPayment,reversePayment} from './payments.js';
import {fields,ref,requireValue} from '../core/input.js';

export const commands={
  'add-station':addStation,
  'add-agreement':addAgreement,
  'instruct-batch':instructBatch,
  'record-intake':recordIntake,
  'file-certificate':fileCertificate,
  'check-certificate':checkCertificate,
  'release-batch':releaseBatch,
  'place-demand':placeDemand,
  'reserve-allocation':reserve,
  'release-allocation':release,
  'issue-claim':issueClaim,
  'issue-statement':issueStatement,
  'dispatch-statement':dispatchStatement,
  'receive-statement':receiveStatement,
  'record-payment':addPayment,
  'reverse-payment':reversePayment
};

export type Command=keyof typeof commands;

export function command(raw:unknown){
  const v=fields(raw,['name','body']);
  const name=ref(v.name,'办理动作');
  requireValue(Object.hasOwn(commands,name),'command','无法识别办理动作：'+name,400);
  return {name:name as Command,body:v.body};
}
