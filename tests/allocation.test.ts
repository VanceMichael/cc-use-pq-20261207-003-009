import test from 'node:test';
import assert from 'node:assert/strict';
import {actors,agreement,hold,issue,office,published,request,reservation,setup} from './helpers.js';
import {demandBalance} from '../src/business/claims.js';
import {supplyBalance} from '../src/business/supply.js';
import {allocationCandidates} from '../src/report/planning.js';
import {supplyGap} from '../src/report/supply-gap.js';
import {claimView,demandView} from '../src/report/accounts.js';

test('先占用再发放，只减少一次供给与需求余量',()=>{
  const db=office();
  try {
    reservation(db);
    const waiting=db.journal.read(state=>supplyBalance(state,'lot'));
    assert.equal(waiting.freeKg,250);
    assert.equal(waiting.reservedKg,450);
    assert.equal(waiting.claimedKg,0);
    issue(db);
    const sent=db.journal.read(state=>supplyBalance(state,'lot'));
    assert.equal(sent.freeKg,250);
    assert.equal(sent.reservedKg,0);
    assert.equal(sent.claimedKg,450);
    const demand=db.journal.read(state=>demandBalance(state,'need'));
    assert.deepEqual(demand,{reservedKg:0,claimedKg:450,freeKg:250});
    const view=db.journal.read(state=>claimView(state,actors.buyer,'claim'));
    assert.equal(view.dueCents,39150);
    assert.equal(view.purpose,'freight-program');
    assert.equal(view.lines[0].sourceReference,'采购单 lot');
    assert.equal(view.lines[0].evidenceIndex,'证明 lot');
    assert.throws(()=>db.journal.read(state=>claimView(state,actors.air,'claim')),/不可见/);
    assert.throws(()=>db.write('review','issue-claim',{id:'again',allocation:'hold'}),/待确认/);
    assert.throws(()=>db.write('planner','release-allocation',{allocation:'hold',note:'重复让出'}),/不能再次释放/);
  } finally {db.journal.close();}
});

test('释放某份预约后可以重新用量，错误的组合整体无效',()=>{
  const db=office();
  try {
    reservation(db);
    published(db,'bad',{certificate:{intensity:300}});
    const previous=db.journal.read((_state,version)=>version);
    assert.throws(()=>db.write('planner','reserve-allocation',{id:'mixed',demand:'need',items:[{batch:'lot',kg:100},{batch:'bad',kg:50}]}),/强度超过/);
    assert.equal(db.journal.read((_state,version)=>version),previous);
    assert.throws(()=>db.write('planner','reserve-allocation',{...hold,id:'too-large'}),/未分配量/);
    db.write('planner','release-allocation',{allocation:'hold',note:'客户改计划'});
    assert.equal(db.journal.read(state=>supplyBalance(state,'lot')).freeKg,700);
    db.write('planner','reserve-allocation',{...hold,id:'fresh'});
    const view=db.journal.read(state=>demandView(state,actors.planner,'need'));
    assert.deepEqual(view.allocations.map(a=>[a.id,a.state]),[['fresh','reserved'],['hold','released']]);
    assert.ok(view.balance.reservedKg===450&&view.balance.claimedKg===0);
    assert.throws(()=>db.write('review','issue-claim',{id:'old',allocation:'hold'}),/待确认/);
  } finally {db.journal.close();}
});

test('批次的准入随协议用量、来源和日期改变',()=>{
  const db=office();
  try {
    setup(db);
    db.write('admin','add-agreement',{...agreement,id:'late',validFrom:'2026-04-15'});
    published(db,'early');
    published(db,'strong',{intake:{day:'2026-04-17'},certificate:{intensity:251}});
    published(db,'biomass',{batch:{pathway:'residue'},intake:{day:'2026-04-17'}});
    published(db,'good',{intake:{day:'2026-04-18'}});
    db.write('buyer','place-demand',{...request,agreement:'late',kg:220});
    const result=db.journal.read(state=>allocationCandidates(state,actors.planner,'need'));
    assert.equal(result.availableKg,700);
    assert.equal(result.maxCoverageKg,220);
    assert.deepEqual(result.rows.find(row=>row.batch==='early')?.reasons,['accepted-outside-agreement']);
    assert.deepEqual(result.rows.find(row=>row.batch==='strong')?.reasons,['intensity-above-limit']);
    assert.deepEqual(result.rows.find(row=>row.batch==='biomass')?.reasons,['pathway-not-in-agreement']);
    assert.equal(result.rows[0].batch,'good');
    assert.throws(()=>db.write('planner','reserve-allocation',{...hold,items:[{batch:'early',kg:100}]}),/有效期内/);
    db.write('planner','reserve-allocation',{...hold,items:[{batch:'good',kg:200}]});
    assert.equal(db.journal.read(state=>supplyBalance(state,'good')).freeKg,500);
  } finally {db.journal.close();}
});

test('月度覆盖分析不会重复承诺同一批可用量',()=>{
  const db=office();
  try {
    setup(db);
    db.write('admin','add-agreement',{...agreement,id:'flexible',customer:'air',pathways:['residue','waste-oil']});
    published(db,'a-oil',{certificate:{acceptedKg:300}});
    published(db,'z-residue',{batch:{pathway:'residue'},certificate:{acceptedKg:300}});
    db.write('air','place-demand',{...request,id:'a-open',agreement:'flexible',kg:300});
    db.write('buyer','place-demand',{...request,id:'z-oil',kg:450});
    const summary=db.journal.read(state=>supplyGap(state,actors.planner,'east','2026-04'));
    assert.equal(summary.requirements,750);
    assert.equal(summary.coverage,600);
    assert.equal(summary.plan.find(line=>line.demand==='z-oil')?.batch,'a-oil');
    assert.equal(summary.plan.find(line=>line.demand==='a-open')?.batch,'z-residue');
    assert.equal(summary.remaining.find(row=>row.demand==='z-oil')?.uncovered,150);
    assert.equal(db.journal.read(state=>state.allocations.size),0);
    assert.equal(db.journal.read(state=>supplyBalance(state,'a-oil')).freeKg,300);
  } finally {db.journal.close();}
});
