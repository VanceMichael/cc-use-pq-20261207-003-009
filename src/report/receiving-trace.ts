import type {Actor,State,Intake} from '../business/model.js';
import {permissions,stationOf} from '../business/directory.js';
import {ordered,sum} from '../core/input.js';

interface Daily {
  day:string;
  totalAccepted:number;
  totalHeld:number;
  rows:Array<Intake&{supplier:string;lot:string;route:string;verified:boolean}>;
}
export function receivingTrace(state:State,user:Actor,station:string,from:string,through:string,ticket?:string){
  permissions(user,['administrator','reviewer','receiving','finance'],station);
  stationOf(state,station);
  const days=new Map<string,Daily>();
  for (const entry of state.batches.values()){
    if (entry.batch.station!==station) continue;
    for (const intake of entry.intakes){
      if (intake.day<from||intake.day>through||ticket&&ticket!==intake.ticket) continue;
      const current=days.get(intake.day)??{day:intake.day,totalAccepted:0,totalHeld:0,rows:[]};
      current.rows.push({
        ...intake,
        supplier:entry.batch.supplier,
        lot:entry.batch.supplierLot,
        route:entry.batch.pathway,
        verified:entry.releasedCertificate!==null
      });
      current.totalAccepted=sum([current.totalAccepted,intake.acceptedKg],'当日累计签收');
      current.totalHeld=sum([current.totalHeld,intake.heldKg],'当日累计暂挂');
      days.set(intake.day,current);
    }
  }
  return {
    station,from,through,
    count:sum([...days.values()].map(row=>row.rows.length),'签收记录数'),
    days:[...days.values()].sort((a,b)=>ordered(a.day,b.day)).map(day=>({
      ...day,rows:day.rows.sort((a,b)=>ordered(a.id,b.id))
    }))
  };
}
