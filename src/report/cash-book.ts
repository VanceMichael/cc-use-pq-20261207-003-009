import {ordered,requireValue,sum} from '../core/input.js';
import {customerPosition} from '../business/payments.js';
import {permissions,stationOf} from '../business/directory.js';
import type {Actor,State,StatementEntry} from '../business/model.js';

function customers(state:State,entry:StatementEntry){
  const clients=[...new Set(entry.statement.lines.map(l=>l.customer))].sort(ordered);
  return clients.map(id=>{
    const position=customerPosition(state,entry.statement.id,id);
    const received=entry.receipts.get(id)??null;
    const stateOf=!entry.dispatch?'undispatched':!received?'awaiting-receipt':position.open?'receivable':'settled';
    return {
      id,
      status:stateOf,
      dispatchAt:entry.dispatch?.sentAt??null,
      receiptAt:received?.receivedAt??null,
      dueCents:position.charge,
      receivedCents:position.received,
      outstandingCents:position.open,
      numberOfClaims:position.lines.length
    };
  });
}

export function cashBook(state:State,actor:Actor,station:string,month:string){
  permissions(actor,['finance','administrator'],station);
  const directory=stationOf(state,station);
  const statements=[...state.statements.values()].filter(x=>x.statement.station===station&&x.statement.month===month);
  requireValue(statements.length<=1,'statement-state','同月存在多份关闭账单',500);
  const entry=statements[0];
  const lines=entry?customers(state,entry):[];
  return {
    station,month,currency:directory.currency,
    statement:entry?.statement.id??null,
    issuedAt:entry?.statement.issuedAt??null,
    totals:{
      issuedCents:sum(lines.map(r=>r.dueCents),'已发账单'),
      receivedCents:sum(lines.map(r=>r.receivedCents),'已收净额'),
      outstandingCents:sum(lines.map(r=>r.outstandingCents),'未收净额'),
      dispatchedAccounts:lines.filter(line=>line.dispatchAt).length,
      acceptedAccounts:lines.filter(line=>line.receiptAt).length
    },
    lines
  };
}
