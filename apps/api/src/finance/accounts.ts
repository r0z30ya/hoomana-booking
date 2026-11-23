import type { TenantTx } from '@hmn/db';

export class FinanceConflict extends Error {}
export type Command =
 | {kind:'receipt'; patient:string; booking:string|null; amount:number; method:string; note:string; at:string}
 | {kind:'refund'; receipt:string; amount:number; method:string; note:string; at:string}
 | {kind:'expense'; category:string; amount:number; method:string; note:string; at:string}
 | {kind:'perform'; booking:string; at:string}
 | {kind:'allocate'; receipt:string; booking:string; amount:number; at:string}
 | {kind:'method'; title:string; type:string}
 | {kind:'method-status'; method:string; active:boolean};

/** One READ COMMITTED tenant transaction, including replay detection and the effect. */
export async function applyCommand(tx:TenantTx,t:string,actor:string,key:string,c:Command) {
 const payload=JSON.stringify({actor,...c});
 const inserted=await tx.$executeRaw`INSERT INTO finance_commands("tenantId",id,payload) VALUES(${t}::uuid,${key}::uuid,${payload}::jsonb) ON CONFLICT DO NOTHING`;
 if (!inserted) {
  const rows=await tx.$queryRaw<{same:boolean}[]>`SELECT payload=${payload}::jsonb AS same FROM finance_commands WHERE "tenantId"=${t}::uuid AND id=${key}::uuid`;
  if (!rows[0]?.same) throw new FinanceConflict('Idempotency key already used');
  return;
 }
 switch(c.kind){
 case 'allocate':
  await tx.$executeRaw`INSERT INTO finance_allocations("tenantId",id,receipt,booking,amount,actor) VALUES(${t}::uuid,${key}::uuid,${c.receipt}::uuid,${c.booking},${c.amount}::integer,${actor}::uuid)`;break;
 case 'receipt':
  await tx.$executeRaw`INSERT INTO client_payments(id,"tenantId","clientId",booking,"amountTomans",method,note,"paidAt",actor) VALUES(${key}::uuid,${t}::uuid,${c.patient}::uuid,${c.booking},${c.amount}::integer,${c.method},${c.note},${c.at}::timestamptz,${actor}::uuid)`;break;
 case 'refund':case 'expense':
  await tx.$executeRaw`INSERT INTO finance_outflows(id,"tenantId",receipt,category,amount,method,note,at,actor) VALUES(${key}::uuid,${t}::uuid,${c.kind==='refund'?c.receipt:null}::uuid,${c.kind==='expense'?c.category:null},${c.amount}::integer,${c.method},${c.note},${c.at}::timestamptz,${actor}::uuid)`;break;
 case 'perform':
  if (!await tx.$executeRaw`UPDATE finance_bookings SET performed=${c.at}::timestamptz,recorder=${actor}::uuid WHERE "tenantId"=${t}::uuid AND uid=${c.booking} AND NOT cancelled AND performed IS NULL`) throw new FinanceConflict('Booking unavailable or already performed');break;
 case 'method':
  await tx.$executeRaw`INSERT INTO finance_methods("tenantId",id,title,kind) VALUES(${t}::uuid,${key},${c.title},${c.type})`;break;
 case 'method-status':
  if (!await tx.$executeRaw`UPDATE finance_methods SET active=${c.active} WHERE "tenantId"=${t}::uuid AND id=${c.method}`) throw new FinanceConflict('Unknown method');break;
 }
}

/** Half-open local calendar range; bigint/numeric totals cross JSON as decimal strings. */
export async function report(tx:TenantTx,t:string,from:string,until:string){
 const cash=await tx.$queryRaw`SELECT method,grouping(method)::int AS overall,coalesce(sum(amount) filter(where kind='receipt'),0)::text receipts,coalesce(sum(amount) filter(where kind='refund'),0)::text refunds,coalesce(sum(amount) filter(where kind='expense'),0)::text expenses,coalesce(sum(amount) filter(where kind<>'receipt'),0)::text outflow,coalesce(sum(case when kind='receipt' then amount else -amount end),0)::text net FROM finance_movements WHERE "tenantId"=${t}::uuid AND at>=(${from}::date::timestamp at time zone 'Asia/Tehran') AND at<(${until}::date::timestamp at time zone 'Asia/Tehran') GROUP BY GROUPING SETS((),(method)) ORDER BY overall DESC,method`;
 const work=await tx.$queryRaw`SELECT doctor,coalesce(catalog::text,service) service,max(title) title,grouping(doctor)::int overall,count(*)::text count,sum(price)::text value,count(*) filter(where price is null)::text unknown FROM finance_bookings WHERE "tenantId"=${t}::uuid AND NOT cancelled AND performed>=(${from}::date::timestamp at time zone 'Asia/Tehran') AND performed<(${until}::date::timestamp at time zone 'Asia/Tehran') GROUP BY GROUPING SETS((),(doctor,coalesce(catalog::text,service))) ORDER BY overall DESC,doctor,service`;
 return {cash,work};
}
export async function patientAccount(tx:TenantTx,t:string,p:string){
 const bookings=await tx.$queryRaw`SELECT uid,title,price,deposit,cancelled,performed,net::text,balance::text FROM finance_balances WHERE "tenantId"=${t}::uuid AND patient=${p}::uuid ORDER BY uid`;
 const movements=await tx.$queryRaw`SELECT id,booking,at,kind,amount,method,note,receipt FROM finance_movements WHERE "tenantId"=${t}::uuid AND patient=${p}::uuid ORDER BY at DESC,id`;
 const credits=await tx.$queryRaw`SELECT p.id,p."amountTomans" amount,(p."amountTomans" - coalesce((SELECT sum(o.amount) FROM finance_outflows o WHERE o."tenantId"=p."tenantId" AND o.receipt=p.id),0) - coalesce((SELECT sum(a.amount - coalesce((SELECT sum(r.amount) FROM finance_allocation_reversals r WHERE r."tenantId"=a."tenantId" AND r.allocation=a.id),0)) FROM finance_allocations a WHERE a."tenantId"=p."tenantId" AND a.receipt=p.id),0))::text available FROM client_payments p WHERE p."tenantId"=${t}::uuid AND p."clientId"=${p}::uuid ORDER BY p."paidAt" DESC,p.id`;
 return {bookings,movements,credits};
}
