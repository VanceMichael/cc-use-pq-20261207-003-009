import {present,requireValue} from '../core/input.js';
import type {Event,State} from '../business/model.js';

export function empty():State{
  return {
    stations:new Map(),
    agreements:new Map(),
    batches:new Map(),
    certificates:new Map(),
    demands:new Map(),
    allocations:new Map(),
    claims:new Map(),
    statements:new Map(),
    payments:new Map(),
    paymentAdjustments:new Map(),
    carryovers:new Map()
  };
}

export function replay(state:State,event:Event,actor:string){
  switch (event.type){
    case 'station-added': {
      state.stations.set(event.value.id,event.value);
      break;
    }
    case 'agreement-added': {
      state.agreements.set(event.value.id,event.value);
      break;
    }
    case 'batch-instructed': {
      state.batches.set(event.value.id,{
        batch:event.value,
        intakes:[],
        certificate:null,
        releasedCertificate:null
      });
      break;
    }
    case 'intake-recorded': {
      present(state.batches,event.value.batch).intakes.push(event.value);
      break;
    }
    case 'certificate-filed': {
      state.certificates.set(event.value.id,{source:event.value,filedBy:actor,check:null});
      present(state.batches,event.value.batch).certificate=event.value.id;
      break;
    }
    case 'certificate-checked': {
      present(state.certificates,event.certificate).check=event.value;
      break;
    }
    case 'batch-released': {
      present(state.batches,event.batch).releasedCertificate=event.certificate;
      break;
    }
    case 'demand-placed': {
      state.demands.set(event.value.id,{demand:event.value,raisedBy:actor});
      break;
    }
    case 'allocation-reserved': {
      state.allocations.set(event.value.id,{
        allocation:event.value,
        by:actor,
        claim:null,
        releasedNote:null
      });
      break;
    }
    case 'allocation-released': {
      present(state.allocations,event.allocation).releasedNote=event.note;
      break;
    }
    case 'claim-issued': {
      const {value}=event;
      present(state.allocations,value.allocation).claim=value.id;
      state.claims.set(value.id,value);
      break;
    }
    case 'carryover-registered': {
      state.carryovers.set(event.value.id,{carryover:event.value});
      break;
    }
    case 'carryover-confirmed': {
      const entry=present(state.carryovers,event.carryover);
      entry.carryover.status='confirmed';
      entry.carryover.confirmed=event.value;
      break;
    }
    case 'carryover-revoked': {
      const entry=present(state.carryovers,event.carryover);
      entry.carryover.status='revoked';
      entry.carryover.revoked={
        signer:event.value.signer,
        at:event.value.at,
        note:event.value.note,
        reason:event.reason,
        exitedKg:event.exitedKg,
        issuedKg:event.issuedKg
      };
      break;
    }
    case 'carryover-expired': {
      const entry=present(state.carryovers,event.carryover);
      entry.carryover.status='expired';
      entry.carryover.expired={
        signer:event.value.signer,
        at:event.value.at,
        note:event.value.note,
        expiredKg:event.expiredKg
      };
      break;
    }
    case 'statement-issued': {
      state.statements.set(event.value.id,{statement:event.value,dispatch:null,receipts:new Map()});
      break;
    }
    case 'statement-dispatched': {
      present(state.statements,event.statement).dispatch={
        reference:event.reference,
        sentAt:event.at
      };
      break;
    }
    case 'statement-received': {
      const entry=present(state.statements,event.statement);
      const receipts=new Map(entry.receipts);
      receipts.set(event.customer,{code:event.code,receivedAt:event.at});
      entry.receipts=receipts;
      break;
    }
    case 'payment-recorded': {
      state.payments.set(event.value.id,event.value);
      break;
    }
    case 'payment-reversed': {
      state.paymentAdjustments.set(event.value.id,event.value);
      break;
    }
    default: {
      requireValue(false,'journal-event','日志包含不受支持的事件',500);
    }
  }
}
