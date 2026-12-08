import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Journal} from '../src/journal/storage.js';
import {actors,agreement,batch,intake,office,published,setup} from './helpers.js';
import {batchAccount,supplyBalance} from '../src/business/supply.js';
import {carryBoard,carryCandidates,carryView} from '../src/report/carry.js';
import {audit} from '../src/report/integrity.js';
import {packet} from '../src/report/evidence-packet.js';
import {timeline} from '../src/report/timeline.js';
import {demandView} from '../src/report/accounts.js';
import {settlementPreview} from '../src/business/settlement.js';

const aprDemand={id:'need-apr',agreement:'contract',station:'east',month:'2026-04',kg:500,memo:'4月已确认预约'};
const aprHold={id:'hold-apr',demand:'need-apr',items:[{batch:'lot',kg:400}]};
const carryBody={
  id:'carry-0405',station:'east',sourceMonth:'2026-04',targetMonth:'2026-05',
  agreement:'contract',deadline:'2026-05-20',memo:'4月获批未用量接续5月同一用途',
  lines:[{batch:'lot',kg:300}]
};
const mayFreightDemand={id:'need-may-freight',agreement:'contract',station:'east',month:'2026-05',kg:300,memo:'5月货运用途'};
const airAgreement={
  ...agreement,id:'air-contract',customer:'air',validFrom:'2026-05-01',validThrough:'2026-07-31',
  pathways:['waste-oil'] as const,purpose:'airline-program' as const,maxIntensity:300,centsPerKilogram:60
};
const mayAirDemand={id:'need-may-air',agreement:'air-contract',station:'east',month:'2026-05',kg:200,memo:'5月航空用途'};

test('结转确认把未用量划出原月：原预约仍可发放，新申请不能动用划出范围',()=>{
  const db=office();
  try {
    setup(db);
    published(db);
    db.write('buyer','place-demand',aprDemand);
    db.write('planner','reserve-allocation',aprHold);
    db.timezone('2026-05-02T09:00:00.000Z');
    const registered=db.write('planner','register-carryover',carryBody);
    assert.deepEqual(registered.eventTypes,['carryover-registered']);
    // 登记只是办理草稿，确认前不锁定原月余量
    assert.equal(db.journal.read(state=>supplyBalance(state,'lot')).freeKg,300);
    db.write('review','confirm-carryover',{carryover:'carry-0405',note:'证书、路线、强度与协议窗口均许可'});
    const locked=db.journal.read(state=>batchAccount(state,'lot'));
    assert.equal(locked.releasedKg,700);
    assert.equal(locked.reservedKg,400);
    assert.equal(locked.carryOutKg,300);
    assert.equal(locked.freeKg,0);
    // 新的原月申请不能使用已划出但尚未实发的范围
    const version=db.journal.read((_s,v)=>v);
    assert.throws(()=>db.write('planner','reserve-allocation',{
      id:'hold-new',demand:'need-apr',items:[{batch:'lot',kg:100}]}),/可用量不足/);
    assert.equal(db.journal.read((_s,v)=>v),version);
    // 原月已确认预约仍能办理发放
    db.write('review','issue-claim',{id:'claim-apr',allocation:'hold-apr'});
    const issued=db.journal.read(state=>batchAccount(state,'lot'));
    assert.equal(issued.claimedKg,400);
    assert.equal(issued.reservedKg,0);
    assert.equal(issued.carryOutKg,300);
    assert.equal(issued.freeKg,0);
    assert.throws(()=>db.write('review','confirm-carryover',{carryover:'carry-0405',note:'重复确认'}),/待确认/);
    assert.throws(()=>db.write('planner','register-carryover',carryBody),/已存在/);
  } finally {db.journal.close();}
});

test('次月两个不同用途竞争结转量：仅原约定同用途可取，期限内撤销退出未发并保留凭证差额',()=>{
  const db=office();
  try {
    setup(db);
    published(db);
    db.write('buyer','place-demand',aprDemand);
    db.write('planner','reserve-allocation',aprHold);
    db.timezone('2026-05-02T09:00:00.000Z');
    db.write('planner','register-carryover',carryBody);
    db.write('review','confirm-carryover',{carryover:'carry-0405',note:'条件齐备'});
    db.write('review','issue-claim',{id:'claim-apr',allocation:'hold-apr'});
    // 原月结算单先行出具
    db.timezone('2026-05-04T08:00:00.000Z');
    const aprPreview=db.journal.read(state=>settlementPreview(state,'east','2026-04'));
    db.write('finance','issue-statement',{id:'apr',station:'east',month:'2026-04',proof:aprPreview.proof});
    db.write('finance','dispatch-statement',{statement:'apr',reference:'MSG-APR'});
    db.write('buyer','receive-statement',{statement:'apr',code:'SIGN-APR'});

    // 次月：一条受限本地来源 + 两个不同用途申请
    db.timezone('2026-05-08T08:00:00.000Z');
    db.write('admin','add-agreement',airAgreement);
    db.write('recv','instruct-batch',batch('may-lot',{month:'2026-05',expectedKg:500,supplierLot:'ext-may-lot'}));
    db.write('recv','record-intake',intake('may-lot',{id:'int-may-lot',day:'2026-05-03',acceptedKg:120,heldKg:0,ticket:'磅单 may-lot'}));
    db.write('recv','file-certificate',{
      id:'cert-may-lot',batch:'may-lot',issuer:'cooperative',externalId:'approval-may-lot',
      serial:'serial-may-lot',acceptedKg:100,intensity:210,method:'demo-method',evidence:'证明 may-lot'
    });
    db.write('review','check-certificate',{certificate:'cert-may-lot',outcome:'approve',note:'核对5月本地磅单'});
    db.write('recv','release-batch',{batch:'may-lot'});
    db.write('buyer','place-demand',mayFreightDemand);
    db.write('air','place-demand',mayAirDemand);

    const freightOptions=db.journal.read(state=>carryCandidates(state,actors.planner,'need-may-freight'));
    const freightOption=freightOptions.carries[0];
    assert.equal(freightOption.id,'carry-0405');
    assert.equal(freightOption.carryPurpose,'freight-program');
    assert.equal(freightOption.eligible,true);
    assert.equal(freightOption.availableForDemandKg,300);
    assert.deepEqual(freightOption.reasons,[]);
    const airOptions=db.journal.read(state=>carryCandidates(state,actors.planner,'need-may-air'));
    const airOption=airOptions.carries[0];
    assert.equal(airOption.eligible,false);
    assert.equal(airOption.availableForDemandKg,0);
    assert.ok(airOption.reasons.includes('carry-purpose-mismatch'));
    assert.equal(airOption.lines[0].purposeMatch,false);

    const board=db.journal.read(state=>carryBoard(state,actors.finance,'east','2026-05'));
    const boardFreight=board.demands.find(d=>d.demand==='need-may-freight')!;
    const boardAir=board.demands.find(d=>d.demand==='need-may-air')!;
    assert.equal(boardFreight.localAvailableKg,100);
    assert.equal(boardAir.localAvailableKg,100);
    assert.equal(boardFreight.carryOptions[0].eligible,true);
    assert.equal(boardAir.carryOptions[0].eligible,false);
    assert.equal(board.targetCarries[0].status,'confirmed');

    // 异用途申请不能取得结转量
    assert.throws(()=>db.write('planner','reserve-carryover',{
      id:'hold-may-air',demand:'need-may-air',carryover:'carry-0405',items:[{batch:'lot',kg:50}]}),
      /同一用途/);
    // 同用途划拨 150 并发放凭证；本地 100 也发放；再预约结转 60 留待撤销
    db.write('planner','reserve-carryover',{
      id:'hold-may-carry',demand:'need-may-freight',carryover:'carry-0405',items:[{batch:'lot',kg:150}]});
    db.write('review','issue-claim',{id:'claim-may-carry',allocation:'hold-may-carry'});
    const carryClaim=db.journal.read(state=>state.claims.get('claim-may-carry')!);
    assert.equal(carryClaim.carryover,'carry-0405');
    assert.equal(carryClaim.month,'2026-05');
    assert.equal(carryClaim.purpose,'freight-program');
    assert.equal(carryClaim.lines[0].batch,'lot');
    assert.equal(carryClaim.dueCents,13050);
    db.write('planner','reserve-allocation',{
      id:'hold-may-local',demand:'need-may-freight',items:[{batch:'may-lot',kg:100}]});
    db.write('review','issue-claim',{id:'claim-may-local',allocation:'hold-may-local'});
    db.write('planner','reserve-carryover',{
      id:'hold-may-carry-2',demand:'need-may-freight',carryover:'carry-0405',items:[{batch:'lot',kg:50}]});
    const mid=db.journal.read(state=>carryView(state,actors.planner,'carry-0405'));
    assert.equal(mid.usage.reservedKg,50);
    assert.equal(mid.usage.claimedKg,150);
    assert.equal(mid.usage.availableKg,100);

    // 划拨期限内（2026-05-15 ≤ 截止 05-20）因证据条件不成立撤销
    db.timezone('2026-05-15T10:00:00.000Z');
    const revoked=db.write('review','revoke-carryover',{
      carryover:'carry-0405',reason:'证据条件不成立：结转证明的外部批准无法复核'});
    assert.deepEqual(revoked.eventTypes,['carryover-revoked','allocation-released']);
    const view=db.journal.read(state=>carryView(state,actors.finance,'carry-0405'));
    assert.equal(view.carryover.status,'revoked');
    assert.equal(view.carryover.revoked?.issuedKg,150);
    assert.equal(view.carryover.revoked?.exitedKg,150);
    assert.equal(view.differences.length,1);
    assert.equal(view.differences[0].claim,'claim-may-carry');
    assert.equal(view.differences[0].kg,150);
    assert.equal(view.differenceCents,13050);
    assert.equal(view.differences[0].status,'pending-verification');
    const lot=db.journal.read(state=>batchAccount(state,'lot'));
    assert.equal(lot.claimedKg,400);
    assert.equal(lot.terminalClaimedKg,150);
    assert.equal(lot.revokedExitedKg,150);
    assert.equal(lot.carryOutKg,0);
    assert.equal(lot.freeKg,0);
    const demand=db.journal.read(state=>demandView(state,actors.planner,'need-may-freight'));
    assert.deepEqual(demand.balance,{reservedKg:0,claimedKg:250,freeKg:50});
    assert.equal(demand.allocations.find(a=>a.id==='hold-may-carry-2')?.state,'released');
    assert.equal(demand.allocations.find(a=>a.id==='hold-may-carry')?.state,'issued');

    // 两期审计都应自洽，5月审计列出待核差额而非错误
    const mayAudit=db.journal.read(state=>audit(state,actors.finance,'east','2026-05'));
    assert.deepEqual(mayAudit.errors,[]);
    assert.equal(mayAudit.balanced,true);
    assert.equal(mayAudit.carryDifferences.length,1);
    assert.equal(mayAudit.carryDifferences[0].claim,'claim-may-carry');
    const aprAudit=db.journal.read(state=>audit(state,actors.finance,'east','2026-04'));
    assert.deepEqual(aprAudit.errors,[]);

    // 次月关账：账单保留已发凭证，证据包含原月签收与两次决定
    db.timezone('2026-06-02T08:00:00.000Z');
    const mayPreview=db.journal.read(state=>settlementPreview(state,'east','2026-05'));
    assert.deepEqual(mayPreview.pending,[]);
    assert.equal(mayPreview.totalKg,250);
    db.write('finance','issue-statement',{id:'may',station:'east',month:'2026-05',proof:mayPreview.proof});
    const packetResult=db.journal.read(state=>packet(state,actors.finance,'may'));
    const document=packetResult.document as Record<string,any>;
    assert.equal(document.statement.id,'may');
    const carryDoc=document.carryovers[0];
    assert.equal(carryDoc.id,'carry-0405');
    assert.equal(carryDoc.status,'revoked');
    assert.equal(carryDoc.confirmed.signer,'review');
    assert.equal(carryDoc.revoked.signer,'review');
    assert.ok(carryDoc.revoked.reason.includes('证据条件'));
    assert.equal(carryDoc.differences[0].claim,'claim-may-carry');
    const lotCopy=document.sourceBatches.find((b:any)=>b.batch==='lot');
    assert.equal(lotCopy.intakes[0].ticket,'磅单 lot');
    assert.equal(lotCopy.approvedBy,'review');
    assert.ok(document.sourceBatches.some((b:any)=>b.batch==='may-lot'));
    assert.deepEqual(document.sourceStatements,[{id:'apr',month:'2026-04'}]);

    const history=db.journal.read((state,_version,entries)=>
      timeline(state,actors.finance,'carryover','carry-0405',entries,0));
    const types=history.events.flatMap((line:any)=>line.events.map((event:any)=>event.type));
    for (const type of ['carryover-registered','carryover-confirmed','carryover-revoked',
      'allocation-released','allocation-reserved','claim-issued']){
      assert.ok(types.includes(type),`时间线缺少 ${type}`);
    }
    assert.ok(history.linked.claim.includes('claim-may-carry'));
    assert.ok(history.linked.carryover.includes('carry-0405'));
  } finally {db.journal.close();}
});

test('截止日后未用结转量过期归零，过期单与超期划拨都被拒绝',()=>{
  const db=office();
  try {
    setup(db);
    published(db);
    db.write('buyer','place-demand',{...mayFreightDemand,kg:300});
    db.timezone('2026-05-02T09:00:00.000Z');
    db.write('planner','register-carryover',{...carryBody,id:'carry-exp',deadline:'2026-05-10'});
    db.write('review','confirm-carryover',{carryover:'carry-exp',note:'条件齐备'});
    db.timezone('2026-05-09T09:00:00.000Z');
    assert.throws(()=>db.write('finance','expire-carryover',{carryover:'carry-exp'}),/尚未结束/);
    assert.throws(()=>db.write('planner','expire-carryover',{carryover:'carry-exp'}),/角色/);
    db.timezone('2026-05-12T09:00:00.000Z');
    assert.throws(()=>db.write('planner','reserve-carryover',{
      id:'hold-late',demand:'need-may-freight',carryover:'carry-exp',items:[{batch:'lot',kg:10}]}),
      /截止日/);
    const expired=db.write('finance','expire-carryover',{carryover:'carry-exp'});
    assert.deepEqual(expired.eventTypes,['carryover-expired']);
    const account=db.journal.read(state=>batchAccount(state,'lot'));
    assert.equal(account.expiredZeroedKg,300);
    assert.equal(account.carryOutKg,0);
    assert.equal(account.freeKg,400);
    const view=db.journal.read(state=>carryView(state,actors.finance,'carry-exp'));
    assert.equal(view.carryover.status,'expired');
    assert.equal(view.carryover.expired?.expiredKg,300);
    assert.throws(()=>db.write('planner','reserve-carryover',{
      id:'hold-after',demand:'need-may-freight',carryover:'carry-exp',items:[{batch:'lot',kg:10}]}),
      /不能划拨/);
    assert.throws(()=>db.write('finance','expire-carryover',{carryover:'carry-exp'}),/只有已确认/);
  } finally {db.journal.close();}
});

test('结转办理的来源、月序、截止日、路线和角色边界',()=>{
  const db=office();
  try {
    setup(db);
    published(db);
    published(db,'bio',{batch:{pathway:'residue'}});
    db.timezone('2026-05-02T09:00:00.000Z');
    assert.throws(()=>db.write('buyer','register-carryover',carryBody),/角色/);
    assert.throws(()=>db.write('planner','register-carryover',{...carryBody,targetMonth:'2026-06'}),
      /后一业务月/);
    assert.throws(()=>db.write('planner','register-carryover',{...carryBody,deadline:'2026-04-30'}),
      /落在目标业务月/);
    assert.throws(()=>db.write('planner','register-carryover',{...carryBody,lines:[{batch:'bio',kg:100}]}),
      /路线/);
    assert.throws(()=>db.write('planner','register-carryover',{...carryBody,lines:[{batch:'lot',kg:701}]}),
      /未占用余量/);
    assert.throws(()=>db.write('planner','confirm-carryover',{carryover:'missing',note:'x'}),/找不到记录/);
    assert.throws(()=>db.write('planner','register-carryover',{...carryBody,id:'bad-deadline',deadline:'2026-05-01'}),
      /不能早于办理日/);
    // 截止日当天等于办理日仍可登记
    const ok=db.write('planner','register-carryover',{...carryBody,id:'carry-edge',deadline:'2026-05-02'});
    assert.deepEqual(ok.eventTypes,['carryover-registered']);
    assert.equal(db.journal.read(state=>state.carryovers.has('carry-edge')),true);
  } finally {db.journal.close();}
});

test('命令别名与 reserve-allocation 携带 carryover 字段走同一结转划拨',()=>{
  const db=office();
  try {
    setup(db);
    published(db);
    db.write('buyer','place-demand',{id:'need-may-alias',agreement:'contract',station:'east',month:'2026-05',kg:200,memo:'别名验收'});
    db.timezone('2026-05-02T09:00:00.000Z');
    const created=db.write('planner','create-carryover',{
      id:'carry-alias',station:'east',sourceMonth:'2026-04',targetMonth:'2026-05',
      agreement:'contract',deadline:'2026-05-20',lines:[{batch:'lot',kg:200}]});
    assert.deepEqual(created.eventTypes,['carryover-registered']);
    db.write('review','check-carryover',{carryover:'carry-alias',note:'别名确认'});
    // 统一占用入口携带 carryover 时按结转池划拨
    db.write('planner','reserve-allocation',{
      id:'h1',demand:'need-may-alias',carryover:'carry-alias',items:[{batch:'lot',kg:120}]});
    const linked=db.journal.read(state=>state.allocations.get('h1')!.allocation.carryover);
    assert.equal(linked,'carry-alias');
    // 别名动作同样可用，且正好用完份额
    db.write('planner','allocate-carryover',{
      id:'h2',demand:'need-may-alias',carryover:'carry-alias',items:[{batch:'lot',kg:80}]});
    assert.throws(()=>db.write('planner','reserve-carryover',{
      id:'h3',demand:'need-may-alias',carryover:'carry-alias',items:[{batch:'lot',kg:1}]}),
      /未分配量|可划拨量不足/);
    db.timezone('2026-05-15T09:00:00.000Z');
    const cancelled=db.write('review','cancel-carryover',{carryover:'carry-alias',reason:'别名撤销验收'});
    assert.deepEqual(cancelled.eventTypes,['carryover-revoked','allocation-released','allocation-released']);
    const account=db.journal.read(state=>batchAccount(state,'lot'));
    assert.equal(account.revokedExitedKg,200);
    assert.equal(account.freeKg,500);
  } finally {db.journal.close();}
});

test('原月关账后补入来件不能改写已核对份额，重启后结转决定完整重放',()=>{
  const directory=mkdtempSync(join(tmpdir(),'carry-restart-'));
  const file=join(directory,'office.sqlite');
  const db=office(file);
  let reopened:Journal|undefined;
  try {
    setup(db);
    published(db);
    db.write('buyer','place-demand',aprDemand);
    db.write('planner','reserve-allocation',aprHold);
    db.timezone('2026-05-02T09:00:00.000Z');
    db.write('planner','register-carryover',carryBody);
    db.write('review','confirm-carryover',{carryover:'carry-0405',note:'核对完成'});
    db.write('review','issue-claim',{id:'claim-apr',allocation:'hold-apr'});
    db.timezone('2026-05-04T08:00:00.000Z');
    const preview=db.journal.read(state=>settlementPreview(state,'east','2026-04'));
    db.write('finance','issue-statement',{id:'apr',station:'east',month:'2026-04',proof:preview.proof});
    // 关账后任何原月来件都被既有冻结规则拒绝
    assert.throws(()=>db.write('recv','instruct-batch',batch('late',{month:'2026-04'})),/已出具账单/);
    assert.throws(()=>db.write('recv','record-intake',
      intake('lot',{id:'int-late',ticket:'迟来磅单',day:'2026-04-20',acceptedKg:10,heldKg:0})),/已出具账单/);
    // 事后新增的延展约定不能偷换已核对结转的约定与截止日
    db.write('admin','add-agreement',{...agreement,id:'contract-ext',validThrough:'2026-08-31',purpose:'airline-program'});
    const frozen=db.journal.read(state=>carryView(state,actors.planner,'carry-0405'));
    assert.equal(frozen.carryover.agreement,'contract');
    assert.equal(frozen.carryover.deadline,'2026-05-20');
    assert.equal(frozen.carryover.kg,300);
    assert.equal(frozen.carryover.status,'confirmed');
    const closedVersion=db.journal.read((_state,version)=>version);
    db.journal.close();
    reopened=new Journal(file,()=>'2026-06-01T00:00:00.000Z');
    const replayed=reopened.read(state=>carryView(state,actors.finance,'carry-0405'));
    assert.equal(replayed.carryover.status,'confirmed');
    assert.equal(replayed.carryover.confirmed?.signer,'review');
    assert.equal(reopened.read(state=>batchAccount(state,'lot')).carryOutKg,300);
    assert.equal(reopened.read((_state,version)=>version),closedVersion);
    reopened.close();
    reopened=undefined;
  } finally {
    reopened?.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
