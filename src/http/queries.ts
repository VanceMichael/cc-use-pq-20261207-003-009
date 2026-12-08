import {Fault,day,integer,label,period,ref,requireValue} from '../core/input.js';
import {permissions} from '../business/directory.js';
import type {Actor,State} from '../business/model.js';
import {settlementPreview} from '../business/settlement.js';
import {paymentView} from '../business/payments.js';
import {agreementView,claimView,demandView,statementView,stationView,supplyView,traceLine} from '../report/accounts.js';
import {obligations} from '../report/obligations.js';
import {audit} from '../report/integrity.js';
import {intakeDesk} from '../report/intake-desk.js';
import {allocationCandidates} from '../report/planning.js';
import {cashBook} from '../report/cash-book.js';
import {packet} from '../report/evidence-packet.js';
import {supplyGap} from '../report/supply-gap.js';
import {dispatchBoard} from '../report/dispatch-board.js';
import {receivingTrace} from '../report/receiving-trace.js';
import {carryBoard,carryCandidates,carryView} from '../report/carry.js';
import {timeline,type JournalLine} from '../report/timeline.js';
import {parameter,queryKeys} from './transport.js';

export function query(state:State,user:Actor,parts:string[],url:URL,history:JournalLine[]){
  const [scope,kind,arg,extra,value]=parts;
  if (scope!=='v1') throw new Fault('route','找不到该接口',404);
  if (parts.length===3){
    const id=ref(arg,'查询编号');
    const plain={
      batches:supplyView,
      demands:demandView,
      claims:claimView,
      agreements:agreementView,
      statements:statementView,
      carryovers:carryView,
      carryover:carryView,
      'carry-over':carryView
    };
    if (Object.hasOwn(plain,kind)){
      queryKeys(url,[]);
      return plain[kind as keyof typeof plain](state,user,id);
    }
    if (kind==='stations'||kind==='obligations'||kind==='audit'||kind==='intake-desk'||kind==='settlement-preview'||kind==='cash-book'||kind==='supply-gap'||kind==='carry-board'){
      queryKeys(url,['month']);
      const month=period(parameter(url,'month'));
      if (kind==='stations') return stationView(state,user,id,month);
      if (kind==='obligations') return obligations(state,user,id,month);
      if (kind==='audit') return audit(state,user,id,month);
      if (kind==='intake-desk') return intakeDesk(state,user,id,month);
      if (kind==='supply-gap') return supplyGap(state,user,id,month);
      if (kind==='carry-board') return carryBoard(state,user,id,month);
      if (kind==='cash-book') return cashBook(state,user,id,month);
      permissions(user,['finance','administrator'],id);
      return settlementPreview(state,id,month);
    }
  }
  if (parts.length===3&&kind==='dispatch-board'){
    queryKeys(url,['from','through','phase']);
    return dispatchBoard(state,user,ref(arg,'站点'),period(parameter(url,'from')),period(parameter(url,'through')),
      url.searchParams.has('phase')?parameter(url,'phase'):null);
  }
  if (parts.length===3&&kind==='receiving-trace'){
    queryKeys(url,['from','through','ticket']);
    const from=day(parameter(url,'from'));
    const through=day(parameter(url,'through'));
    requireValue(from<=through,'receiving-range','结束日期早于起始日期');
    const ticket=url.searchParams.has('ticket')?label(parameter(url,'ticket'),'磅单'):undefined;
    return receivingTrace(state,user,ref(arg,'站点'),from,through,ticket);
  }
  if (parts.length===4&&kind==='timeline'){
    queryKeys(url,['after']);
    const raw=url.searchParams.has('after')?parameter(url,'after'):'0';
    requireValue(/^\d+$/.test(raw),'timeline-cursor','游标必须是非负整数',400);
    const after=integer(Number(raw),0,Number.MAX_SAFE_INTEGER,'游标');
    return timeline(state,user,arg,ref(extra,'台账编号'),history,after);
  }
  if (parts.length===4&&kind==='statements'&&extra==='evidence'){
    queryKeys(url,[]);
    return packet(state,user,ref(arg,'结算账单'));
  }
  if (parts.length===4&&kind==='demands'&&extra==='candidates'){
    queryKeys(url,[]);
    return allocationCandidates(state,user,ref(arg,'需求编号'));
  }
  if (parts.length===4&&kind==='demands'&&extra==='carry-candidates'){
    queryKeys(url,[]);
    return carryCandidates(state,user,ref(arg,'需求编号'));
  }
  if (parts.length===5&&kind==='statements'){
    queryKeys(url,[]);
    const id=ref(arg,'结算账单');
    if (extra==='claim') return traceLine(state,user,id,ref(value,'申领'));
    if (extra==='payment') return paymentView(state,{actor:user,at:''},id,ref(value,'客户'));
  }
  throw new Fault('route','找不到该接口',404);
}
