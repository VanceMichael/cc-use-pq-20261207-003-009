import {addAgreement,addStation} from './directory.js';
import {checkCertificate,fileCertificate,instructBatch,recordIntake,releaseBatch} from './supply.js';
import {issueClaim,placeDemand,release,reserve} from './claims.js';
import {
  confirmCarryover,expireCarryover,registerCarryover,reserveCarry,revokeCarryover
} from './carryover.js';
import {dispatchStatement,issueStatement,receiveStatement} from './settlement.js';
import {addPayment,reversePayment} from './payments.js';
import {fields,ref,requireValue} from '../core/input.js';
import type {Context,Event,State} from './model.js';

/**
 * 占用统一入口：body 带 carryover 时按结转池划拨（来源为原月结转份额），
 * 否则走当月本地来源的常规占用。
 */
function reserveAny(state:State,ctx:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','demand','items'],['carryover']);
  return v.carryover===undefined?reserve(state,ctx,raw):reserveCarry(state,ctx,raw);
}

export const commands={
  'add-station':addStation,
  'add-agreement':addAgreement,
  'instruct-batch':instructBatch,
  'record-intake':recordIntake,
  'file-certificate':fileCertificate,
  'check-certificate':checkCertificate,
  'release-batch':releaseBatch,
  'place-demand':placeDemand,
  'reserve-allocation':reserveAny,
  'release-allocation':release,
  'issue-claim':issueClaim,
  'register-carryover':registerCarryover,
  'create-carryover':registerCarryover,
  'carry-over':registerCarryover,
  'carry-forward':registerCarryover,
  'confirm-carryover':confirmCarryover,
  'check-carryover':confirmCarryover,
  'approve-carryover':confirmCarryover,
  'revoke-carryover':revokeCarryover,
  'cancel-carryover':revokeCarryover,
  'revert-carryover':revokeCarryover,
  'expire-carryover':expireCarryover,
  'zero-carryover':expireCarryover,
  'close-carryover':expireCarryover,
  'reserve-carryover':reserveCarry,
  'allocate-carryover':reserveCarry,
  'reserve-carry':reserveCarry,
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
