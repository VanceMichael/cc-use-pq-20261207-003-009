import {sum,ordered,requireValue} from '../core/input.js';
import {permissions,stationOf} from '../business/directory.js';
import {customerPosition} from '../business/payments.js';
import type {Actor,State,StatementEntry} from '../business/model.js';

const phases=['not-dispatched','waiting-for-receipt','balance-due','fully-paid'] as const;
type Phase=typeof phases[number];

function actorsByCustomer(entry:StatementEntry){
  return [...new Set(entry.statement.lines.map(row=>row.customer))].sort(ordered);
}

function customerRows(state:State,entry:StatementEntry,target:Phase|null){
  const rows=[];
  for (const customer of actorsByCustomer(entry)){
    const record=entry.receipts.get(customer)??null;
    const balances=customerPosition(state,entry.statement.id,customer);
    let phase:Phase;
    if (!entry.dispatch) phase='not-dispatched';
    else if (!record) phase='waiting-for-receipt';
    else if (balances.open>0) phase='balance-due';
    else phase='fully-paid';
    if (target!==null&&phase!==target) continue;
    rows.push({
      statement:entry.statement.id,
      month:entry.statement.month,
      currency:entry.statement.currency,
      customer,
      phase,
      sentAt:entry.dispatch?.sentAt??null,
      signedAt:record?.receivedAt??null,
      charge:balances.charge,
      received:balances.received,
      outstanding:balances.open
    });
  }
  return rows;
}

export function dispatchBoard(state:State,actor:Actor,station:string,from:string,to:string,phase:string|null){
  permissions(actor,['administrator','finance'],station);
  stationOf(state,station);
  requireValue(from<=to,'board-range','结束月份早于起始月份');
  const target=phase===null?null:phases.find(value=>value===phase);
  requireValue(target!==undefined,'board-phase','列表状态未知');
  const records=[...state.statements.values()].filter(x=>{
    const s=x.statement;
    return s.station===station&&from<=s.month&&s.month<=to;
  }).sort((a,b)=>ordered(a.statement.month,b.statement.month));
  const rows=records.flatMap(entry=>customerRows(state,entry,target));
  return {
    station,from,to,
    totals:{
      lines:rows.length,
      distinctCustomers:new Set(rows.map(row=>row.customer)).size,
      charge:sum(rows.map(row=>row.charge),'累计开账金额'),
      received:sum(rows.map(row=>row.received),'累计持有收款'),
      outstanding:sum(rows.map(row=>row.outstanding),'累计应收未收')
    },
    rows
  };
}
