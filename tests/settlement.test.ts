import test from 'node:test';
import assert from 'node:assert/strict';
import {actors,closeDate,hold,issue,office,reservation} from './helpers.js';
import {settlementPreview} from '../src/business/settlement.js';
import {customerPosition,paymentView} from '../src/business/payments.js';
import {demandView,statementView,traceLine} from '../src/report/accounts.js';
import {packet} from '../src/report/evidence-packet.js';
import {cashBook} from '../src/report/cash-book.js';
import {dispatchBoard} from '../src/report/dispatch-board.js';
import {audit} from '../src/report/integrity.js';
import {timeline} from '../src/report/timeline.js';

function preview(db:ReturnType<typeof office>){
  return db.journal.read(state=>settlementPreview(state,'east','2026-04'));
}

function billing(db:ReturnType<typeof office>){
  const current=preview(db);
  db.timezone(closeDate);
  db.write('finance','issue-statement',{id:'apr',station:'east',month:'2026-04',proof:current.proof});
  return current;
}
function outgoing(db:ReturnType<typeof office>){
  db.write('finance','dispatch-statement',{statement:'apr',reference:'SO-001'});
  db.write('buyer','receive-statement',{statement:'apr',code:'AC-123'});
}

test('核对摘要过时和待办阻止关账，已出账明细锁定',()=>{
  const db=office();
  try {
    reservation(db);
    const before=preview(db);
    assert.deepEqual(before.pending,['hold']);
    assert.equal(before.totalKg,0);
    issue(db);
    assert.throws(()=>db.write('finance','issue-statement',{id:'apr',station:'east',month:'2026-04',proof:before.proof}),/结束后/);
    db.timezone(closeDate);
    assert.throws(()=>db.write('finance','issue-statement',{id:'apr',station:'east',month:'2026-04',proof:before.proof}),/已变化/);
    db.write('planner','reserve-allocation',{...hold,id:'unfinished',items:[{batch:'lot',kg:100}]});
    const pending=preview(db);
    assert.equal(pending.totalKg,450);
    assert.equal(pending.totalCents,39150);
    assert.throws(()=>db.write('finance','issue-statement',{id:'apr',station:'east',month:'2026-04',proof:pending.proof}),/unfinished/);
    db.write('planner','release-allocation',{allocation:'unfinished',note:'不参与结算'});
    billing(db);
    assert.throws(()=>db.write('planner','reserve-allocation',{...hold,id:'late'}),/已出具账单/);
    const old=db.journal.read(state=>statementView(state,actors.finance,'apr'));
    assert.ok('statement' in old);
    assert.equal(old.statement?.lines[0].claim,'claim');
    assert.equal(old.statement?.proof,pending.proof);
    const result=db.journal.read(state=>traceLine(state,actors.finance,'apr','claim'));
    assert.equal(result.claim.lines[0].batch,'lot');
    assert.equal(result.claim.proof,result.line.proof);
    assert.equal(db.journal.read(state=>demandView(state,actors.buyer,'need')).balance.freeKg,250);
  } finally {db.journal.close();}
});

test('账单送达、客户回执和到账是三项独立办理',()=>{
  const db=office();
  try {
    reservation(db);
    issue(db);
    billing(db);
    const request={
      id:'payment',statement:'apr',customer:'cargo',bankRef:'BK-121',day:'2026-05-04',currency:'CNY',
      total:8000,assignments:[{claim:'claim',cents:8000}]
    };
    assert.throws(()=>db.journal.read(state=>statementView(state,actors.buyer,'apr')),/未|找不到/);
    assert.throws(()=>db.write('finance','record-payment',request),/尚未获/);
    db.write('finance','dispatch-statement',{statement:'apr',reference:'SO-001'});
    assert.throws(()=>db.write('air','receive-statement',{statement:'apr',code:'AC-123'}),/找不到/);
    assert.throws(()=>db.write('finance','record-payment',request),/尚未获/);
    db.write('buyer','receive-statement',{statement:'apr',code:'AC-123'});
    assert.throws(()=>db.write('finance','record-payment',{...request,currency:'USD'}),/币种/);
    assert.throws(()=>db.write('finance','record-payment',{...request,total:7999}),/合计/);
    assert.throws(()=>db.write('finance','record-payment',{...request,day:'2026-05-03'}),/到账日/);
    assert.throws(()=>db.write('finance','record-payment',{...request,assignments:[{claim:'unknown',cents:8000}]}),/其他客户/);
    db.write('finance','record-payment',request);
    assert.throws(()=>db.write('finance','record-payment',{...request,id:'another'}),/已使用/);
    const cash=db.journal.read(state=>cashBook(state,actors.finance,'east','2026-04'));
    assert.equal(cash.totals.acceptedAccounts,1);
    assert.equal(cash.totals.receivedCents,8000);
    assert.equal(cash.totals.outstandingCents,31150);
    const board=db.journal.read(state=>dispatchBoard(state,actors.finance,'east','2026-04','2026-05','balance-due'));
    assert.equal(board.rows[0].phase,'balance-due');
    assert.equal(board.totals.distinctCustomers,1);
  } finally {db.journal.close();}
});

test('部分冲回保持原单、原账单、当前未收及原证据',()=>{
  const db=office();
  try {
    reservation(db);
    issue(db);
    billing(db);
    outgoing(db);
    db.write('finance','record-payment',{
      id:'payment',statement:'apr',customer:'cargo',bankRef:'BK-201',day:'2026-05-04',currency:'CNY',
      total:39150,assignments:[{claim:'claim',cents:39150}]
    });
    const baseline=db.journal.read(state=>packet(state,actors.finance,'apr'));
    assert.equal(baseline.document.sourceBatches[0].measured.quantityOutsideCertificateKg,50);
    assert.equal(baseline.document.claims[0].methodBreakdown[0].intensityWeight,85500);
    const before=db.journal.read(state=>customerPosition(state,'apr','cargo'));
    assert.equal(before.open,0);
    const reversal={
      id:'return',payment:'payment',bankRef:'BK-202',day:'2026-05-04',
      reason:'银行回报部分原路撤销',assignments:[{claim:'claim',cents:1600}]
    };
    db.write('finance','reverse-payment',reversal);
    assert.throws(()=>db.write('finance','reverse-payment',{...reversal,id:'over',bankRef:'BK-203',
      assignments:[{claim:'claim',cents:39150}]}),/超过余额/);
    const after=db.journal.read(state=>paymentView(state,{actor:actors.buyer,at:closeDate},'apr','cargo'));
    assert.equal(after.received,37550);
    assert.equal(after.open,1600);
    assert.equal(after.payments[0].total,39150);
    assert.equal(after.adjustments[0].total,1600);
    assert.ok(!Object.hasOwn(after.payments[0],'bankRef'));
    assert.equal(db.journal.read(state=>packet(state,actors.finance,'apr')).fingerprint,baseline.fingerprint);
    const report=db.journal.read(state=>audit(state,actors.finance,'east','2026-04'));
    assert.equal(report.balanced,true);
    assert.deepEqual(report.errors,[]);
    const history=db.journal.read((state,_version,entries)=>timeline(state,actors.finance,'statement','apr',entries,0));
    assert.ok(history.events.some(row=>row.events.some(e=>e.type==='payment-reversed')));
    assert.ok(history.events.some(row=>row.events.some(e=>e.type==='intake-recorded')));
    assert.ok(history.linked.claim.includes('claim'));
    assert.equal(history.next,null);
  } finally {db.journal.close();}
});
