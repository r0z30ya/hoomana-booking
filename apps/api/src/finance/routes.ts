import type { FastifyInstance, FastifyRequest } from 'fastify';
import { withTenantTx, type PrismaClient } from '@hmn/db';
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from '@hmn/shared';
import { currentSession } from '../auth/session.js';
import { applyCommand, FinanceConflict, patientAccount, report, type Command } from './accounts.js';

function text(v:unknown,max:number){if(typeof v!=='string'||!v.trim()||v.trim().length>max) throw new ValidationError('Invalid text');return v.trim();}
function uuid(v:unknown){const s=text(v,36);if(!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s))throw new ValidationError('Invalid identifier');return s.toLowerCase();}
function day(v:unknown){const s=text(v,10);if(!/^\d{4}-\d\d-\d\d$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s)throw new ValidationError('Invalid date');return s;}
function parse(v:unknown):Command {
 if(!v||typeof v!=='object'||Array.isArray(v))throw new ValidationError('Invalid command');const b=v as Record<string,unknown>;
 if(b.kind==='method'){const type=text(b.type,30);if(!['CARD','TRANSFER','CASH','OTHER'].includes(type))throw new ValidationError('Invalid method type');return {kind:b.kind,title:text(b.title,120),type};}
 if(b.kind==='method-status'){if(typeof b.active!=='boolean')throw new ValidationError('Invalid status');return {kind:b.kind,method:text(b.method,64),active:b.active};}
 const when=text(b.at,40);if(!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(when)||!Number.isFinite(Date.parse(when))||Date.parse(when)>Date.now())throw new ValidationError('Invalid timestamp');const at=new Date(when).toISOString();
 if(b.kind==='perform')return {kind:b.kind,booking:text(b.booking,100),at};
 const amount=b.amount;if(typeof amount!=='number'||!Number.isInteger(amount)||amount<1||amount>2_000_000_000)throw new ValidationError('Invalid amount');
 if(b.kind==='allocate')return {kind:b.kind,receipt:uuid(b.receipt),booking:text(b.booking,100),amount,at};
 const base={amount,at,method:text(b.method,64),note:b.kind==='receipt'&&!b.note?'':text(b.note,500)};
 switch(b.kind){case 'receipt':return {...base,kind:b.kind,patient:uuid(b.patient),booking:b.booking==null?null:text(b.booking,100)};case 'refund':return {...base,kind:b.kind,receipt:uuid(b.receipt)};case 'expense':return {...base,kind:b.kind,category:text(b.category,100)};default:throw new ValidationError('Invalid command');}
}
export function financeRoutes(app:FastifyInstance,{client}:{client:PrismaClient}){
 async function context(r:FastifyRequest){const s=await currentSession(client,r);if(!s)throw new UnauthorizedError();const t=s.activeTenantId;if(!t)throw new ForbiddenError();const membership=await withTenantTx(client,t,tx=>tx.tenantMembership.findUnique({where:{tenantId_userId:{tenantId:t,userId:s.userId}}}));if(!membership||!['OWNER','RECEPTION'].includes(membership.role))throw new ForbiddenError();return {t,actor:s.userId,owner:membership.role==='OWNER'};}
 app.post('/tenant/finance/commands',async r=>{
  try{const u=new URL(r.headers.origin??'');if(!['http:','https:'].includes(u.protocol)||u.host!==r.headers.host)throw Error();}catch{throw new ForbiddenError();}
  const {t,actor,owner}=await context(r);const c=parse(r.body),key=uuid(r.headers['idempotency-key']);if(!owner&&['method','method-status'].includes(c.kind))throw new ForbiddenError();
  try{await withTenantTx(client,t,tx=>applyCommand(tx,t,actor,key,c));}catch(e){const meta=(e as {meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}})?.meta;const code=meta?.code??meta?.driverAdapterError?.cause?.originalCode;if(e instanceof FinanceConflict||['23514','23505','23503'].includes(code??''))throw new ConflictError('Finance command rejected');throw e;}return {id:key};
 });
 app.get('/tenant/finance/methods',async r=>{const {t,owner}=await context(r);return withTenantTx(client,t,async tx=>{await tx.$executeRaw`SELECT finance_seed_methods(${t}::uuid)`;return {owner,methods:await tx.$queryRaw`SELECT id,title,kind,active FROM finance_methods WHERE "tenantId"=${t}::uuid ORDER BY title,id`};});});
 app.get('/tenant/finance/patients/:id',async r=>{const {t}=await context(r);const p=uuid((r.params as {id:string}).id);return withTenantTx(client,t,async tx=>{if(!await tx.clientRecord.findFirst({where:{id:p,tenantId:t}}))throw new NotFoundError();return patientAccount(tx,t,p);});});
 app.get('/tenant/finance/report',async r=>{const {t}=await context(r);const query=r.query as Record<string,unknown>,from=day(query.from),until=day(query.until);if(until<=from)throw new ValidationError('Invalid range');return withTenantTx(client,t,tx=>report(tx,t,from,until));});
}
