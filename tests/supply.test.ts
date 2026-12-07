import test from 'node:test';
import assert from 'node:assert/strict';
import {agreement,batch,certificate,incoming,intake,office,published,request,setup,actors} from './helpers.js';
import {supplyBalance} from '../src/business/supply.js';
import {intakeDesk} from '../src/report/intake-desk.js';
import {receivingTrace} from '../src/report/receiving-trace.js';

test('计划、签收和证书分别守住三种数量口径',()=>{
  const db=office();
  try {
    setup(db);
    db.write('recv','instruct-batch',batch());
    const empty=db.journal.read(state=>supplyBalance(state,'lot'));
    assert.deepEqual(empty,{certificate:null,acceptedKg:0,heldKg:0,releasedKg:0,reservedKg:0,claimedKg:0,freeKg:0});
    db.write('recv','record-intake',intake());
    const signed=db.journal.read(state=>supplyBalance(state,'lot'));
    assert.equal(signed.acceptedKg,750);
    assert.equal(signed.heldKg,120);
    assert.equal(signed.freeKg,0);
    assert.throws(()=>db.write('recv','file-certificate',certificate('lot',{acceptedKg:751})),/超过实际签收/);
    const before=db.journal.read((_state,version)=>version);
    assert.throws(()=>db.write('recv','record-intake',intake('lot',{id:'extra',ticket:'另票',acceptedKg:200,heldKg:0})),/累计超过/);
    assert.equal(db.journal.read((_state,version)=>version),before);
    db.write('recv','file-certificate',certificate());
    assert.throws(()=>db.write('recv','release-batch',{batch:'lot'}),/经审核员/);
    db.write('review','check-certificate',{certificate:'cert-lot',outcome:'approve',note:'按磅单核对'});
    db.write('recv','release-batch',{batch:'lot'});
    const after=db.journal.read(state=>supplyBalance(state,'lot'));
    assert.equal(after.releasedKg,700);
    assert.equal(after.freeKg,700);
    assert.equal(after.certificate?.evidence,'证明 lot');
    assert.equal(after.heldKg,120);
  } finally {db.journal.close();}
});

test('跨站操作、重复外部流水及磅单不能写入',()=>{
  const db=office();
  try {
    setup(db);
    published(db);
    assert.throws(()=>db.write('foreign','instruct-batch',batch('outside')),/站点记录/);
    assert.throws(()=>db.write('recv','instruct-batch',batch('dup',{supplierLot:'ext-lot'})),/已在站点登记/);
    db.write('recv','instruct-batch',batch('second'));
    assert.throws(()=>db.write('recv','record-intake',intake('second',{ticket:'磅单 lot'})),/磅单已用/);
    assert.throws(()=>db.write('recv','record-intake',intake('second',{day:'2026-04-25'})),/已发生/);
    assert.throws(()=>db.write('recv','record-intake',intake('second',{day:'2026-03-31'})),/本站业务日/);
    assert.throws(()=>db.write('recv','record-intake',intake('second',{acceptedKg:0,heldKg:0})),/至少/);
    db.write('recv','record-intake',intake('second'));
    assert.throws(()=>db.write('recv','file-certificate',certificate('second',{serial:'serial-lot'})),/已经登记/);
    const details=db.journal.read(state=>intakeDesk(state,actors.recv,'east','2026-04'));
    assert.equal(details.stages['waiting-for-certificate'],1);
    assert.equal(details.stages.released,1);
    assert.equal(details.figures.expectedKg,2000);
    assert.equal(details.figures.heldKg,240);
    assert.deepEqual(details.list.map(row=>row.source),['ext-lot','ext-second']);
  } finally {db.journal.close();}
});

test('复核拒绝不产生可分配权益，并保留签收线索',()=>{
  const db=office();
  try {
    setup(db);
    incoming(db);
    assert.throws(()=>db.write('recv','check-certificate',{certificate:'cert-lot',outcome:'approve',note:'自行审核'}),/角色/);
    db.write('review','check-certificate',{certificate:'cert-lot',outcome:'reject',note:'证明与本站登记材料不同'});
    assert.throws(()=>db.write('review','check-certificate',{certificate:'cert-lot',outcome:'approve',note:'再改'}),/已经复核/);
    assert.throws(()=>db.write('recv','release-batch',{batch:'lot'}),/经审核员/);
    assert.throws(()=>db.write('recv','record-intake',intake('lot',{id:'late',ticket:'二号',acceptedKg:0,heldKg:2})),/已冻结/);
    const managed=db.journal.read(state=>intakeDesk(state,actors.review,'east','2026-04'));
    assert.equal(managed.stages.rejected,1);
    assert.equal(managed.list[0].certificate?.check?.note,'证明与本站登记材料不同');
    const trace=db.journal.read(state=>receivingTrace(state,actors.recv,'east','2026-04-01','2026-04-12','磅单 lot'));
    assert.equal(trace.count,1);
    assert.equal(trace.days[0].rows[0].verified,false);
    assert.equal(trace.days[0].totalAccepted,750);
  } finally {db.journal.close();}
});

test('开站、协议窗口与客户身份联合限制请求',()=>{
  const db=office();
  try {
    setup(db);
    assert.throws(()=>db.write('admin','add-agreement',{...agreement,id:'early',validFrom:'2025-12-31'}),/早于开站/);
    assert.throws(()=>db.write('admin','add-agreement',{...agreement,id:'bad',validThrough:'2026-02-28'}),/结束早于/);
    assert.throws(()=>db.write('air','place-demand',request),/不可见/);
    assert.throws(()=>db.write('buyer','place-demand',{...request,month:'2026-07'}),/没有重叠/);
    db.write('buyer','place-demand',request);
    assert.throws(()=>db.write('buyer','place-demand',{...request,id:'next',kg:201}),/超过上限/);
    db.write('buyer','place-demand',{...request,id:'next',kg:200});
    assert.equal(db.journal.read(state=>state.demands.size),2);
  } finally {db.journal.close();}
});
