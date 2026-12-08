import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {AddressInfo} from 'node:net';
import {once} from 'node:events';
import {Journal} from '../src/journal/storage.js';
import {service} from '../src/http/service.js';
import {directory} from '../src/http/auth.js';
import {station,tokens} from './helpers.js';

/**
 * 结转业务验收（HTTP 全链路 + 重启回读）：
 * 1) 原月 2026-04 有一笔已确认预约 hold-apr（400kg），批次 cert-lot 发布 700kg；
 * 2) 月底把证书与原约定均许可的 300kg 未用量办理结转 carry-0405 到 2026-05，截止 2026-05-20；
 * 3) 原预约在结转划出后仍发放 claim-apr，并出具/送达/回执/到账原结算单 apr；
 * 4) 次月本地来源仅 may-lot 100kg；两个不同用途申请：货运 contract（同一用途）与航空 air-contract；
 * 5) 两种候选各自回读；异用途申请被拒；同用途取得结转 150kg 并发放凭证，本地 100kg 也发放；
 * 6) 划拨期限内（05-15）撤销结转确认：未发的 50kg 预约与 100kg 未分配退出占用，
 *    已发 150kg 凭证保留为事实并列待核差额；
 * 7) 次月关账出具 may 账单，证据可追溯原月磅单签收、原结算单与确认/撤销两次决定；
 * 8) 关账后补入的原月来件被拒，不能改写结转份额或延长截止日；
 * 9) 重启数据库后回读两期余量、结转单与两份结算单。
 */

const dir=mkdtempSync(join(tmpdir(),'carry-acceptance-'));
const file=join(dir,'office.sqlite');
const users=directory(JSON.parse(readFileSync('fixtures/operators.json','utf8')));
let session:ReturnType<typeof service>|undefined;
let journal:Journal|undefined;
let register='2026-04-20T08:00:00.000Z';
let origin='';
let next=0;

async function open(){
  journal=new Journal(file,()=>register);
  session=service(journal,users);
  session.listen(0,'127.0.0.1');
  await once(session,'listening');
  origin='http://127.0.0.1:'+(session.address() as AddressInfo).port;
}
async function close(){
  if (session){
    const finished=once(session,'close');
    session.close();
    await finished;
    session=undefined;
  }
  if (journal){
    journal.close();
    journal=undefined;
  }
}
async function call(path:string,identity:string,init:RequestInit={}){
  const res=await fetch(origin+path,{
    ...init,
    headers:{authorization:'Bearer '+tokens[identity],...(init.headers??{})}
  });
  const body=await res.json();
  return {status:res.status,body:body as Record<string,any>};
}
async function get(path:string,identity:string,expected=200){
  const r=await call(path,identity);
  assert.equal(r.status,expected,JSON.stringify(r.body));
  return r.body.data as Record<string,any>;
}
async function send(identity:string,name:string,body:unknown,expectedStatus=201,key='write'+(++next)){
  const r=await call('/v1/commands',identity,{
    method:'POST',
    headers:{'content-type':'application/json','idempotency-key':key},
    body:JSON.stringify({name,body})
  });
  assert.equal(r.status,expectedStatus,JSON.stringify(r.body));
  return r.body as Record<string,any>;
}
const setClock=(when:string)=>{register=when;};

const summary:Record<string,unknown>={};

try {
  await open();
  assert.deepEqual(await (await fetch(origin+'/health')).json(),{status:'ok',version:0});

  // ---- 站点与原约定（货运用途，窗口覆盖 4-6 月）----
  await send('admin','add-station',station);
  await send('admin','add-agreement',{
    id:'contract',customer:'cargo',station:'east',validFrom:'2026-04-01',validThrough:'2026-06-30',
    pathways:['waste-oil'],purpose:'freight-program',maxKilograms:900,maxIntensity:250,centsPerKilogram:87
  });

  // ---- 原月 2026-04：批次、磅单、证书、复核、发布 ----
  await send('recv','instruct-batch',{
    id:'lot',station:'east',supplier:'vendor',supplierLot:'ext-lot',pathway:'waste-oil',
    sourceRef:'采购单 lot',expectedKg:1000,month:'2026-04'
  });
  await send('recv','record-intake',{
    id:'int-lot',batch:'lot',day:'2026-04-12',acceptedKg:750,heldKg:120,ticket:'磅单 lot'
  });
  await send('recv','file-certificate',{
    id:'cert-lot',batch:'lot',issuer:'cooperative',externalId:'approval-lot',serial:'serial-lot',
    acceptedKg:700,intensity:190,method:'demo-method',evidence:'证明 lot'
  });
  await send('review','check-certificate',{certificate:'cert-lot',outcome:'approve',note:'核对实际签收与证明'});
  await send('recv','release-batch',{batch:'lot'});

  // ---- 原月有一笔已确认预约 400kg（结转后仍可办理）----
  await send('buyer','place-demand',{
    id:'need-apr',agreement:'contract',station:'east',month:'2026-04',kg:500,memo:'4月货主预约'
  });
  await send('planner','reserve-allocation',{
    id:'hold-apr',demand:'need-apr',items:[{batch:'lot',kg:400}]
  });

  // ---- 月底结转办理：明确来源与截止日 ----
  setClock('2026-05-02T09:00:00.000Z');
  const carryBody={
    id:'carry-0405',station:'east',sourceMonth:'2026-04',targetMonth:'2026-05',
    agreement:'contract',deadline:'2026-05-20',memo:'4月获批未用量接续5月同一货运用途',
    lines:[{batch:'lot',kg:300}]
  };
  await send('planner','register-carryover',carryBody);
  const draft=await get('/v1/carryovers/carry-0405','planner');
  assert.equal(draft.carryover.status,'registered');
  assert.equal(draft.carryover.kg,300);
  assert.equal(draft.usage.availableKg,300);
  await send('review','confirm-carryover',{
    carryover:'carry-0405',note:'证书 cert-lot 已批准；路线/强度/签收窗口与原约定均许可；未用量300'
  });
  const afterConfirm=await get('/v1/batches/lot','planner');
  assert.equal(afterConfirm.balance.releasedKg,700);
  assert.equal(afterConfirm.balance.reservedKg,400);
  assert.equal(afterConfirm.balance.carryOutKg,300);
  assert.equal(afterConfirm.balance.freeKg,0);
  summary.aprilAtCarry={lotBalance:afterConfirm.balance};

  // 新的原月申请不能使用已划出范围
  const blocked=await call('/v1/commands','planner',{
    method:'POST',headers:{'content-type':'application/json','idempotency-key':'blocked-new-apr'},
    body:JSON.stringify({name:'reserve-allocation',body:{id:'hold-extra',demand:'need-apr',
      items:[{batch:'lot',kg:100}]}})
  });
  assert.equal(blocked.status,409,JSON.stringify(blocked.body));
  assert.match(blocked.body.message,/可用量不足/);

  // 原月已确认预约仍能发放
  const aprClaim=await send('review','issue-claim',{id:'claim-apr',allocation:'hold-apr'});
  assert.equal(aprClaim.eventTypes[0],'claim-issued');
  const claimApr=await get('/v1/claims/claim-apr','buyer');
  assert.equal(claimApr.kg,400);
  assert.equal(claimApr.dueCents,34800);
  assert.equal(claimApr.purpose,'freight-program');
  assert.equal(claimApr.lines[0].batch,'lot');

  // ---- 原月结算单出具、送达、回执、到账（原有结算单）----
  setClock('2026-05-04T08:00:00.000Z');
  const aprPreview=await get('/v1/settlement-preview/east?month=2026-04','finance');
  assert.deepEqual(aprPreview.pending,[]);
  assert.equal(aprPreview.totalKg,400);
  await send('finance','issue-statement',{id:'apr',station:'east',month:'2026-04',proof:aprPreview.proof});
  await send('finance','dispatch-statement',{statement:'apr',reference:'MSG-APR-1'});
  await send('buyer','receive-statement',{statement:'apr',code:'SIGN-APR-1'});
  await send('finance','record-payment',{
    id:'payment-apr',statement:'apr',customer:'cargo',bankRef:'BK-APR-1',day:'2026-05-04',
    currency:'CNY',total:34800,assignments:[{claim:'claim-apr',cents:34800}]
  });
  const aprPayment=await get('/v1/statements/apr/payment/cargo','buyer');
  assert.equal(aprPayment.open,0);
  const aprStatement=await get('/v1/statements/apr','finance');
  assert.equal(aprStatement.statement.totalKg,400);
  assert.equal(aprStatement.statement.totalCents,34800);
  assert.equal(aprStatement.statement.lines[0].claim,'claim-apr');
  const aprEvidence=await get('/v1/statements/apr/evidence','finance');
  assert.equal(aprEvidence.document.sourceBatches[0].intakes[0].ticket,'磅单 lot');
  summary.originalStatement={id:'apr',totalKg:aprStatement.statement.totalKg,totalCents:aprStatement.statement.totalCents,
    receipt:aprStatement.accounts[0].receipt?.code,paymentOpen:aprPayment.open};

  // ---- 次月 2026-05：受限本地来源 + 两个不同用途申请 ----
  setClock('2026-05-08T08:00:00.000Z');
  await send('admin','add-agreement',{
    id:'air-contract',customer:'air',station:'east',validFrom:'2026-05-01',validThrough:'2026-07-31',
    pathways:['waste-oil'],purpose:'airline-program',maxKilograms:900,maxIntensity:300,centsPerKilogram:60
  });
  await send('recv','instruct-batch',{
    id:'may-lot',station:'east',supplier:'vendor',supplierLot:'ext-may-lot',pathway:'waste-oil',
    sourceRef:'采购单 may-lot',expectedKg:500,month:'2026-05'
  });
  await send('recv','record-intake',{
    id:'int-may-lot',batch:'may-lot',day:'2026-05-03',acceptedKg:120,heldKg:0,ticket:'磅单 may-lot'
  });
  await send('recv','file-certificate',{
    id:'cert-may-lot',batch:'may-lot',issuer:'cooperative',externalId:'approval-may-lot',serial:'serial-may-lot',
    acceptedKg:100,intensity:210,method:'demo-method',evidence:'证明 may-lot'
  });
  await send('review','check-certificate',{certificate:'cert-may-lot',outcome:'approve',note:'核对5月本地磅单'});
  await send('recv','release-batch',{batch:'may-lot'});
  await send('buyer','place-demand',{
    id:'need-may-freight',agreement:'contract',station:'east',month:'2026-05',kg:300,memo:'5月货运用途，拟接续4月结转'
  });
  await send('air','place-demand',{
    id:'need-may-air',agreement:'air-contract',station:'east',month:'2026-05',kg:200,memo:'5月航空项目用途'
  });

  // 两种候选各自的情况（本地来源受限时）
  const freightCand=await get('/v1/demands/need-may-freight/carry-candidates','planner');
  const airCand=await get('/v1/demands/need-may-air/carry-candidates','planner');
  const freightCarryOpt=freightCand.carries[0];
  const airCarryOpt=airCand.carries[0];
  assert.equal(freightCarryOpt.id,'carry-0405');
  assert.equal(freightCarryOpt.eligible,true);
  assert.equal(freightCarryOpt.availableForDemandKg,300);
  assert.deepEqual(freightCarryOpt.reasons,[]);
  assert.equal(airCarryOpt.eligible,false);
  assert.equal(airCarryOpt.availableForDemandKg,0);
  assert.ok(airCarryOpt.reasons.includes('carry-purpose-mismatch'));
  const freightLocal=await get('/v1/demands/need-may-freight/candidates','planner');
  const airLocal=await get('/v1/demands/need-may-air/candidates','planner');
  assert.equal(freightLocal.availableKg,100);
  assert.equal(airLocal.availableKg,100);
  const board=await get('/v1/carry-board/east?month=2026-05','finance');
  const boardFreight=board.demands.find((d:any)=>d.demand==='need-may-freight')!;
  const boardAir=board.demands.find((d:any)=>d.demand==='need-may-air')!;
  assert.equal(boardFreight.localAvailableKg,100);
  assert.equal(boardAir.localAvailableKg,100);
  assert.equal(boardFreight.carryOptions[0].eligible,true);
  assert.equal(boardAir.carryOptions[0].eligible,false);
  summary.candidates={
    freight:{purpose:freightCand.purpose,localKg:freightLocal.availableKg,
      carryEligible:freightCarryOpt.eligible,carryKg:freightCarryOpt.availableForDemandKg},
    air:{purpose:airCand.purpose,localKg:airLocal.availableKg,
      carryEligible:airCarryOpt.eligible,carryKg:airCarryOpt.availableForDemandKg,reasons:airCarryOpt.reasons}
  };

  // 异用途申请争夺结转量被拒
  const airBlocked=await call('/v1/commands','planner',{
    method:'POST',headers:{'content-type':'application/json','idempotency-key':'blocked-air-carry'},
    body:JSON.stringify({name:'reserve-carryover',body:{id:'hold-may-air',demand:'need-may-air',
      carryover:'carry-0405',items:[{batch:'lot',kg:50}]}})
  });
  assert.equal(airBlocked.status,409,JSON.stringify(airBlocked.body));
  assert.match(airBlocked.body.message,/同一用途/);

  // 同用途取得结转 150 并发放；本地 100 发放；再预约结转 50（撤销时未发）
  await send('planner','reserve-carryover',{
    id:'hold-may-carry',demand:'need-may-freight',carryover:'carry-0405',items:[{batch:'lot',kg:150}]
  });
  await send('review','issue-claim',{id:'claim-may-carry',allocation:'hold-may-carry'});
  await send('planner','reserve-allocation',{
    id:'hold-may-local',demand:'need-may-freight',items:[{batch:'may-lot',kg:100}]
  });
  await send('review','issue-claim',{id:'claim-may-local',allocation:'hold-may-local'});
  await send('planner','reserve-carryover',{
    id:'hold-may-carry-2',demand:'need-may-freight',carryover:'carry-0405',items:[{batch:'lot',kg:50}]
  });
  const midCarry=await get('/v1/carryovers/carry-0405','finance');
  assert.equal(midCarry.usage.reservedKg,50);
  assert.equal(midCarry.usage.claimedKg,150);
  assert.equal(midCarry.usage.availableKg,100);

  // ---- 划拨期限内一次撤销：证据条件不成立 ----
  setClock('2026-05-15T10:00:00.000Z');
  const revoked=await send('review','revoke-carryover',{
    carryover:'carry-0405',reason:'证据条件不成立：结转证明的外部批准与证书支撑无法复核'
  });
  assert.deepEqual(revoked.eventTypes,['carryover-revoked','allocation-released']);
  const carryAfterRevoke=await get('/v1/carryovers/carry-0405','finance');
  assert.equal(carryAfterRevoke.carryover.status,'revoked');
  assert.equal(carryAfterRevoke.carryover.revoked.issuedKg,150);
  assert.equal(carryAfterRevoke.carryover.revoked.exitedKg,150);
  assert.equal(carryAfterRevoke.differences.length,1);
  assert.equal(carryAfterRevoke.differences[0].claim,'claim-may-carry');
  assert.equal(carryAfterRevoke.differenceCents,13050);
  const lotAfterRevoke=await get('/v1/batches/lot','finance');
  assert.equal(lotAfterRevoke.balance.claimedKg,400);
  assert.equal(lotAfterRevoke.balance.terminalClaimedKg,150);
  assert.equal(lotAfterRevoke.balance.revokedExitedKg,150);
  assert.equal(lotAfterRevoke.balance.carryOutKg,0);
  assert.equal(lotAfterRevoke.balance.freeKg,0);
  const mayDemand=await get('/v1/demands/need-may-freight','planner');
  assert.deepEqual(mayDemand.balance,{reservedKg:0,claimedKg:250,freeKg:50});
  assert.equal(mayDemand.allocations.find((a:any)=>a.id==='hold-may-carry-2').state,'released');
  const auditMay=await get('/v1/audit/east?month=2026-05','finance');
  assert.deepEqual(auditMay.errors,[]);
  assert.equal(auditMay.carryDifferences.length,1);
  const auditApr=await get('/v1/audit/east?month=2026-04','finance');
  assert.deepEqual(auditApr.errors,[]);

  // ---- 两期余量回读（关账前快照）----
  const aprStation=await get('/v1/stations/east?month=2026-04','finance');
  const mayStation=await get('/v1/stations/east?month=2026-05','finance');
  assert.equal(aprStation.open,false);
  assert.equal(aprStation.areas.acceptedKg,750);
  assert.equal(aprStation.areas.issuedKg,400);
  assert.equal(aprStation.areas.availableKg,0);
  assert.equal(aprStation.carry.asSourceMonth.revokedExitedKg,150);
  assert.equal(aprStation.carry.asSourceMonth.terminalClaimedKg,150);
  assert.equal(mayStation.open,true);
  assert.equal(mayStation.areas.acceptedKg,120);
  assert.equal(mayStation.areas.issuedKg,100);
  assert.equal(mayStation.areas.availableKg,0);
  assert.equal(mayStation.areas.requestedKg,500);
  assert.equal(mayStation.carry.asTargetMonth.carriedKg,300);
  assert.equal(mayStation.carry.asTargetMonth.revokedExitedKg,150);
  assert.equal(mayStation.carry.asTargetMonth.pendingDifferenceKg,150);
  assert.equal(mayStation.carry.asTargetMonth.revokedOrders,1);
  summary.balancesBeforeMayClose={
    april:{areas:aprStation.areas,carry:aprStation.carry},
    may:{areas:mayStation.areas,carry:mayStation.carry}
  };

  // ---- 次月关账：账单保留已发凭证；证据追溯签收与两次决定 ----
  setClock('2026-06-02T08:00:00.000Z');
  const mayPreview=await get('/v1/settlement-preview/east?month=2026-05','finance');
  assert.deepEqual(mayPreview.pending,[]);
  assert.equal(mayPreview.totalKg,250);
  assert.equal(mayPreview.totalCents,21750);
  await send('finance','issue-statement',{id:'may',station:'east',month:'2026-05',proof:mayPreview.proof});
  await send('finance','dispatch-statement',{statement:'may',reference:'MSG-MAY-1'});
  await send('buyer','receive-statement',{statement:'may',code:'SIGN-MAY-1'});
  await send('finance','record-payment',{
    id:'payment-may',statement:'may',customer:'cargo',bankRef:'BK-MAY-1',day:'2026-06-02',
    currency:'CNY',total:21750,
    assignments:[{claim:'claim-may-carry',cents:13050},{claim:'claim-may-local',cents:8700}]
  });
  const mayStatement=await get('/v1/statements/may','finance');
  assert.equal(mayStatement.statement.totalKg,250);
  assert.equal(mayStatement.statement.totalCents,21750);
  assert.deepEqual(mayStatement.statement.lines.map((l:any)=>l.claim).sort(),
    ['claim-may-carry','claim-may-local']);
  const mayEvidence=await get('/v1/statements/may/evidence','finance');
  const doc=mayEvidence.document as Record<string,any>;
  const carryDoc=doc.carryovers[0];
  assert.equal(carryDoc.id,'carry-0405');
  assert.equal(carryDoc.status,'revoked');
  assert.equal(carryDoc.confirmed.at,'2026-05-02T09:00:00.000Z');
  assert.equal(carryDoc.confirmed.signer,'review');
  assert.equal(carryDoc.revoked.at,'2026-05-15T10:00:00.000Z');
  assert.equal(carryDoc.revoked.signer,'review');
  assert.match(carryDoc.revoked.reason,/证据条件/);
  assert.equal(carryDoc.differences[0].claim,'claim-may-carry');
  const lotCopy=doc.sourceBatches.find((b:any)=>b.batch==='lot');
  assert.equal(lotCopy.intakes[0].ticket,'磅单 lot');
  assert.equal(lotCopy.measured.acceptedKg,750);
  assert.equal(lotCopy.approvedBy,'review');
  assert.ok(doc.sourceBatches.some((b:any)=>b.batch==='may-lot'));
  assert.deepEqual(doc.sourceStatements,[{id:'apr',month:'2026-04'}]);
  // 结转不是新的实物签收：5月证据中 lot 的签收日仍是 2026-04-12，且没有为结转新建批次/签收
  assert.equal(lotCopy.intakes.map((i:any)=>i.day).join(','),'2026-04-12');
  const timeline=await get('/v1/timeline/carryover/carry-0405','finance');
  const types=timeline.events.flatMap((line:any)=>line.events.map((e:any)=>e.type));
  for (const type of ['carryover-registered','carryover-confirmed','carryover-revoked',
    'allocation-released','allocation-reserved','claim-issued']){
    assert.ok(types.includes(type),`timeline missing ${type}`);
  }
  assert.ok(timeline.linked.claim.includes('claim-may-carry'));
  summary.mayStatement={id:'may',totalKg:mayStatement.statement.totalKg,totalCents:mayStatement.statement.totalCents,
    carryDecision:{confirmedAt:carryDoc.confirmed.at,revokedAt:carryDoc.revoked.at,
      issuedKg:carryDoc.revoked.issuedKg,exitedKg:carryDoc.revoked.exitedKg},
    difference:carryDoc.differences[0]};

  // ---- 后续补入的原月来件不能改写已核对份额、不能延长有效期 ----
  const lateBatch=await call('/v1/commands','recv',{
    method:'POST',headers:{'content-type':'application/json','idempotency-key':'late-batch'},
    body:JSON.stringify({name:'instruct-batch',body:batchLike('late-apr')})
  });
  assert.equal(lateBatch.status,409,JSON.stringify(lateBatch.body));
  const lateIntake=await call('/v1/commands','recv',{
    method:'POST',headers:{'content-type':'application/json','idempotency-key':'late-intake'},
    body:JSON.stringify({name:'record-intake',body:{
      id:'int-late',batch:'lot',day:'2026-04-20',acceptedKg:10,heldKg:0,ticket:'迟来磅单'}})
  });
  assert.equal(lateIntake.status,409,JSON.stringify(lateIntake.body));
  // 新增一份声称延长的约定也不能改动结转单上固定的约定与截止日
  await send('admin','add-agreement',{
    id:'contract-ext',customer:'cargo',station:'east',validFrom:'2026-04-01',validThrough:'2026-08-31',
    pathways:['waste-oil'],purpose:'airline-program',maxKilograms:900,maxIntensity:250,centsPerKilogram:87
  });
  const frozen=await get('/v1/carryovers/carry-0405','finance');
  assert.equal(frozen.carryover.agreement,'contract');
  assert.equal(frozen.carryover.deadline,'2026-05-20');
  assert.equal(frozen.carryover.kg,300);

  // ---- 重启回读 ----
  await close();
  setClock('2026-06-03T08:00:00.000Z');
  await open();
  const health=await (await fetch(origin+'/health')).json();
  assert.equal(health.status,'ok');
  assert.ok(health.version>0);
  const restartCarry=await get('/v1/carryovers/carry-0405','finance');
  assert.equal(restartCarry.carryover.status,'revoked');
  assert.equal(restartCarry.carryover.confirmed.signer,'review');
  assert.equal(restartCarry.carryover.revoked.signer,'review');
  assert.equal(restartCarry.differences[0].claim,'claim-may-carry');
  const restartApr=await get('/v1/stations/east?month=2026-04','finance');
  const restartMay=await get('/v1/stations/east?month=2026-05','finance');
  assert.equal(restartApr.carry.asSourceMonth.revokedExitedKg,150);
  assert.equal(restartMay.carry.asTargetMonth.pendingDifferenceKg,150);
  const restartAprStmt=await get('/v1/statements/apr','finance');
  const restartMayStmt=await get('/v1/statements/may','finance');
  assert.equal(restartAprStmt.statement.lines[0].claim,'claim-apr');
  assert.equal(restartMayStmt.statement.totalKg,250);
  const restartBoard=await get('/v1/carry-board/east?month=2026-05','finance');
  assert.equal(restartBoard.targetCarries[0].status,'revoked');
  assert.equal(restartBoard.demands.length,2);
  summary.restart={version:health.version,
    aprilAvailableKg:restartApr.areas.availableKg,
    mayAvailableKg:restartMay.areas.availableKg,
    statements:['apr','may'],
    carryStatus:restartCarry.carryover.status};

  process.stdout.write(JSON.stringify({status:'pass',...summary})+'\n');
} catch (error){
  process.stdout.write(JSON.stringify({status:'fail',error:error instanceof Error?error.message:String(error)})+'\n');
  process.exitCode=1;
  throw error;
} finally {
  await close();
  rmSync(dir,{recursive:true,force:true});
}

function batchLike(id:string){
  return {id,station:'east',supplier:'vendor',supplierLot:'ext-'+id,pathway:'waste-oil',
    sourceRef:'迟来采购 '+id,expectedKg:200,month:'2026-04'};
}
