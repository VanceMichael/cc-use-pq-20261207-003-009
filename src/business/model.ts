export const roles=['administrator','receiving','planner','reviewer','finance','client'] as const;
export const pathways=['waste-oil','residue','synthetic'] as const;
export const uses=['airline-program','freight-program'] as const;
export type Role=typeof roles[number];
export type Pathway=typeof pathways[number];
export type Use=typeof uses[number];

export interface Actor {
  id:string;
  role:Role;
  station:string|null;
  customer:string|null;
}
export interface Station {
  id:string;
  name:string;
  opened:string;
  currency:string;
}
export interface Agreement {
  id:string;
  customer:string;
  station:string;
  validFrom:string;
  validThrough:string;
  pathways:Pathway[];
  purpose:Use;
  maxKilograms:number;
  maxIntensity:number;
  centsPerKilogram:number;
}
export interface Batch {
  station:string;
  id:string;
  supplier:string;
  supplierLot:string;
  pathway:Pathway;
  sourceRef:string;
  expectedKg:number;
  month:string;
}
export interface Intake {
  id:string;
  batch:string;
  station:string;
  day:string;
  acceptedKg:number;
  heldKg:number;
  ticket:string;
}
export interface Certificate {
  id:string;
  batch:string;
  issuer:string;
  externalId:string;
  serial:string;
  acceptedKg:number;
  intensity:number;
  method:string;
  evidence:string;
}
export interface Check {
  signer:string;
  at:string;
  outcome:'approve'|'reject';
  note:string;
}
export interface Demand {
  id:string;
  agreement:string;
  station:string;
  month:string;
  kg:number;
  memo:string;
}
export interface Allocation {
  id:string;
  demand:string;
  station:string;
  kg:number;
  items:Array<{batch:string;certificate:string;kg:number}>;
  /** 经由结转单接续到次月的占用；缺省为当月本地来源占用 */
  carryover?:string;
}
export interface ClaimLine {
  batch:string;
  certificate:string;
  kg:number;
  intensity:number;
  method:string;
  evidence:string;
}
export interface Claim {
  id:string;
  allocation:string;
  demand:string;
  agreement:string;
  station:string;
  customer:string;
  month:string;
  purpose:Use;
  kg:number;
  centsPerKilogram:number;
  dueCents:number;
  lines:ClaimLine[];
  /** 由结转单接续发放时记录来源结转决定；实物签收仍在原月批次上 */
  carryover?:string;
}
export interface StatementLine {
  claim:string;
  customer:string;
  agreement:string;
  purpose:Use;
  kg:number;
  dueCents:number;
  proof:string;
}
export interface Statement {
  id:string;
  station:string;
  month:string;
  issuedAt:string;
  by:string;
  currency:string;
  lines:StatementLine[];
  totalKg:number;
  totalCents:number;
  proof:string;
}
export interface StatementEntry {
  statement:Statement;
  dispatch:{reference:string;sentAt:string}|null;
  receipts:ReadonlyMap<string,{code:string;receivedAt:string}>;
}

export interface Payment {
  id:string;
  statement:string;
  customer:string;
  bankRef:string;
  day:string;
  currency:string;
  total:number;
  assignments:Array<{claim:string;cents:number}>;
  registeredAt:string;
  by:string;
}
export interface PaymentAdjustment {
  id:string;
  payment:string;
  bankRef:string;
  day:string;
  reason:string;
  total:number;
  assignments:Array<{claim:string;cents:number}>;
  registeredAt:string;
  by:string;
}
export type CarryStatus='registered'|'confirmed'|'revoked'|'expired';
export interface CarryLine {
  batch:string;
  certificate:string;
  kg:number;
}
export interface CarryDecision {
  signer:string;
  at:string;
  note:string;
}
export interface CarryRevocation extends CarryDecision {
  reason:string;
  exitedKg:number;
  issuedKg:number;
}
export interface CarryExpiry extends CarryDecision {
  expiredKg:number;
}
export interface Carryover {
  id:string;
  station:string;
  sourceMonth:string;
  targetMonth:string;
  agreement:string;
  purpose:Use;
  deadline:string;
  memo:string;
  lines:CarryLine[];
  kg:number;
  registeredAt:string;
  registeredBy:string;
  status:CarryStatus;
  confirmed:CarryDecision|null;
  revoked:CarryRevocation|null;
  expired:CarryExpiry|null;
}
export interface CarryoverEntry {
  carryover:Carryover;
}
export type Event=
 | {type:'station-added';value:Station}
 | {type:'agreement-added';value:Agreement}
 | {type:'batch-instructed';value:Batch}
 | {type:'intake-recorded';value:Intake}
 | {type:'certificate-filed';value:Certificate}
 | {type:'certificate-checked';certificate:string;value:Check}
 | {type:'batch-released';batch:string;certificate:string}
 | {type:'demand-placed';value:Demand}
 | {type:'allocation-reserved';value:Allocation}
 | {type:'allocation-released';allocation:string;note:string}
 | {type:'claim-issued';value:Claim}
 | {type:'carryover-registered';value:Carryover}
 | {type:'carryover-confirmed';carryover:string;value:CarryDecision}
 | {type:'carryover-revoked';carryover:string;value:CarryDecision;reason:string;exitedKg:number;issuedKg:number}
 | {type:'carryover-expired';carryover:string;value:CarryDecision;expiredKg:number}
 | {type:'statement-issued';value:Statement}
 | {type:'statement-dispatched';statement:string;reference:string;at:string}
 | {type:'statement-received';statement:string;customer:string;code:string;at:string}
 | {type:'payment-recorded';value:Payment}
 | {type:'payment-reversed';value:PaymentAdjustment};

export interface BatchEntry {
  batch:Batch;
  intakes:Intake[];
  certificate:string|null;
  releasedCertificate:string|null;
}
export interface CertificateEntry {
  source:Certificate;
  filedBy:string;
  check:Check|null;
}
export interface DemandEntry {
  demand:Demand;
  raisedBy:string;
}
export interface AllocationEntry {
  allocation:Allocation;
  by:string;
  claim:string|null;
  releasedNote:string|null;
}

export interface State {
  stations:Map<string,Station>;
  agreements:Map<string,Agreement>;
  batches:Map<string,BatchEntry>;
  certificates:Map<string,CertificateEntry>;
  demands:Map<string,DemandEntry>;
  allocations:Map<string,AllocationEntry>;
  claims:Map<string,Claim>;
  statements:Map<string,StatementEntry>;
  payments:Map<string,Payment>;
  paymentAdjustments:Map<string,PaymentAdjustment>;
  carryovers:Map<string,CarryoverEntry>;
}
export interface Context {
  actor:Actor;
  at:string;
}
