// Standalone migration regression. The optional PostgreSQL target must be disposable.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
const testUrl = process.env.FINANCE_TEST_DATABASE_URL;
let db;
if (testUrl) {
 const target = new URL(testUrl);
 if (!['127.0.0.1', 'localhost', '::1'].includes(target.hostname) || target.pathname !== '/postgres') throw Error('Only a disposable local PostgreSQL container is supported');
 const { Client } = await import('pg');
 const client = new Client({ connectionString: testUrl });
 await client.connect();
 db = { exec: sql => client.query(sql), query: async (sql, args) => { const result = await client.query(sql, args); return { rows: result.rows, affectedRows: result.rowCount }; }, close: () => client.end() };
} else db = new PGlite();
const dir = new URL('../packages/db/prisma/migrations/',import.meta.url);
const migrate = async name => { try {await db.exec(readFileSync(new URL(name+'/migration.sql',dir),'utf8'));} catch(e){throw Error(name+': '+e.message);} };
await db.exec(`create role hmn_migrator; create role hmn_app; create role hmn_platform; grant create on schema public to hmn_migrator; grant create on database postgres to hmn_migrator; set role hmn_migrator; create table _prisma_migrations(id text)`);
const target='20261119000000_finance';
for(const name of readdirSync(dir).sort().filter(x=>x<target)) await migrate(name);
await db.exec('reset role');
const tenants=[];
const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
for(const mode of ['SOLO','CLINIC']){
 const t=randomUUID(), p=randomUUID(); tenants.push({t,p});
 await q(`insert into tenants(id,name,slug,"practiceType") values ($1,$2,$2,$2)`,[t,mode]);
 await q(`insert into client_records(id,"tenantId","firstName","lastName",mobile) values($1,$2,'الف','ب','09111111111')`,[p,t]);
 for(const [method,amount] of [['CASH',10000],['CARD',25000]])await q(`insert into client_payments(id,"tenantId","clientId","paidAt","amountTomans",method,note) values(gen_random_uuid(),$1,$2,'2026-01-31T21:00Z',$3,$4,'قدیمی')`,[t,p,amount,method]);
}
const legacy=`select id,"tenantId","clientId","amountTomans","paidAt",method,note,"createdAt" from client_payments order by id`;
const before=await q(legacy);
await db.exec('set role hmn_migrator'); await migrate(target); await migrate('20261123150000_finance_allocations'); await db.exec('reset role');
assert.deepEqual(await q(legacy),before); assert.equal(before.length,4);assert.equal(before.reduce((a,x)=>a+x.amountTomans,0),70000);
assert.equal((await q('select * from client_payments where booking is not null')).length,0);
await db.exec('set role hmn_app');
for(const {t} of tenants){
 await q(`select set_config('app.current_tenant_id',$1,false)`,[t]);
 assert.deepEqual(await q(legacy),before.filter(x=>x.tenantId===t));
 assert.equal((await q('select * from finance_methods')).length,4);
 await assert.rejects(q(`insert into finance_methods("tenantId",id,title,kind) values($1,'x','x','OTHER')`,[tenants.find(x=>x.t!==t).t]),/row-level security/);
}
console.log('PASS migration as hmn_migrator; 4 legacy rows / 70000 tomans unchanged; hmn_app RLS read + write isolation');
// Exercise the production introduction/cancellation adapter against real SQL (not the HTTP engine).
const {introduceBooking,cancelBooking}=await import('../apps/api/src/finance/adapter.ts');
const sql=(parts)=>parts.reduce((s,p,i)=>s+(i?'$'+i:'')+p,'');
const tx={$executeRaw:async(parts,...args)=>(await db.query(sql(parts),args)).affectedRows,$queryRaw:(parts,...args)=>q(sql(parts),args)};
for(const [i,{t,p}] of tenants.entries()){
 await q(`select set_config('app.current_tenant_id',$1,false)`,[t]);
 for(let j=0;j<=i;j++){
  const d=randomUUID(), c=randomUUID(), uid='booking-'+j, service='service-'+j;
  await q(`insert into scheduling_doctors(id,"tenantId",name,"engineUserId","keyCiphertext","keyIv","keyAuthTag","keyVersion") values($1,$2,'Doctor',$3,'','','',1)`,[d,t,j+1]);
  await q(`insert into clinic_services(id,"tenantId",title,duration,interval,capacity,"totalTomans") values($1,$2,'visit',30,30,1,800000)`,[c,t]);
  await q(`insert into doctor_service_assignments("tenantId","doctorId","clinicServiceId","engineServiceId") values($1,$2,$3,$4)`,[t,d,c,service]);
  await q(`insert into client_booking_links("tenantId","clientId","doctorId","bookingUid") values($1,$2,$3,$4)`,[t,p,d,uid]);
  await introduceBooking(tx,{tenantId:t,patient:p,doctor:d,uid,service,title:'visit'});
  await q(`update clinic_services set "totalTomans"=900000 where id=$1`,[c]);
  assert.deepEqual(await q(`select price,deposit,performed,cancelled,doctor from finance_bookings where uid=$1`,[uid]),[{price:800000,deposit:null,performed:null,cancelled:false,doctor:d}]);
  await cancelBooking(tx,t,uid); await cancelBooking(tx,t,uid);
  assert.deepEqual(await q(`select cancelled from finance_bookings where uid=$1`,[uid]),[{cancelled:true}]);
  assert.deepEqual(await q(legacy),before.filter(x=>x.tenantId===t));
 }
}
console.log('PASS SOLO + two-doctor CLINIC booking adapter: snapshot, no deposit, cancellation replay, unchanged receipts');
const {applyCommand,report,patientAccount}=await import('../apps/api/src/finance/accounts.ts');
const {t,p}=tenants[1], actor=randomUUID();
await db.exec('reset role'); await q(`insert into users(id,"displayName") values($1,'staff')`,[actor]); await q(`insert into tenant_memberships("tenantId","userId",role) values($1,$2,'OWNER')`,[t,actor]); await db.exec('set role hmn_app');
const run=async(c,key=randomUUID())=>{await db.exec('begin');try{await applyCommand(tx,t,actor,key,c);await db.exec('commit');return key;}catch(e){await db.exec('rollback');throw e;}};
await q(`update finance_bookings set cancelled=false where uid='booking-0'`);
const at='2026-03-01T10:00Z', booking='booking-0', method='CASH';
const receipt={kind:'receipt',patient:p,amount:500000,at,booking,method,note:''}, id=await run(receipt);
await run(receipt,id); await assert.rejects(run({...receipt,amount:1},id),/already used/);await assert.rejects(run({...receipt,amount:300001}),/allocation/);
await run({kind:'refund',receipt:id,amount:20000,at,method,note:'return'});await assert.rejects(run({kind:'refund',receipt:id,amount:480001,at,method,note:'return'}),/Invalid refund/);
await run({kind:'expense',category:'rent',amount:35000,at,method,note:'office'});
await run({kind:'perform',booking,at});await assert.rejects(run({kind:'perform',booking,at}),/already performed/);
const custom=await run({kind:'method',type:'OTHER',title:'test'});await run({kind:'method-status',method:custom,active:false});await assert.rejects(run({...receipt,method:custom}),/Inactive/);
const acct=await patientAccount(tx,t,p);assert.equal(acct.bookings.find(b=>b.uid===booking).balance,'320000');
const r=await report(tx,t,'2026-03-01','2026-03-02');assert.equal(r.cash[0].net,'445000');assert.equal(r.work[0].value,'800000');assert.equal(r.work[1].count,'1');
console.log('PASS cash ledger, refund/allocation limits, replay and rollback, balance, performed work, report, inactive custom method');
const credit=await run({kind:'receipt',patient:p,amount:200000,at,booking:null,method,note:''});
await run({kind:'allocate',receipt:credit,booking,amount:120000,at});
await assert.rejects(run({kind:'allocate',receipt:credit,booking,amount:81000,at}),/allocation/);
await run({kind:'refund',receipt:credit,amount:100000,at,method,note:'return'});
const account=await patientAccount(tx,t,p);
assert.equal(account.bookings.find(b=>b.uid===booking).balance,'220000');
assert.equal(account.credits.find(c=>c.id===credit).available,'0');
console.log('PASS unallocated credit, allocation limits, and refund reversal of allocated credit');
await db.close();
