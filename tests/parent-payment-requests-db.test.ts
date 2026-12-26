import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateExpenses } from '../services/expenses/src/migrate.js';
import { register } from '../services/expenses/src/routes.js';
import type { ExpenseMember } from '../services/expenses/src/membership.js';
import { ExpenseError } from '../services/expenses/src/errors.js';
import { checkExpenseDatabase } from '../services/expenses/src/db.js';

const url=process.env.EXPENSES_TEST_URL??process.env.GROUPS_TEST_URL;
const group='00000000-0000-4000-8000-000000000001';
const child='aaaaaaaa-0000-4000-8000-000000000001';
const parent='bbbbbbbb-0000-4000-8000-000000000002';
const parentTwo='cccccccc-0000-4000-8000-000000000003';
const creditor='dddddddd-0000-4000-8000-000000000004';
const member:ExpenseMember={active:true,groupFeaturesAvailable:true,role:1,currency:'USD',region:'US'};

describe.skipIf(!url)('parent payment requests PostgreSQL and HTTP',()=>{
  const schema='parent_request_test_'+randomUUID().replaceAll('-','');
  let admin:pg.Pool;let pool:pg.Pool;let app:ReturnType<typeof Fastify>;
  const links=new Set<string>();
  let activeParents=[parent,parentTwo];
  let guardianUnavailable=false;
  let creditorActive=true;
  beforeAll(async()=>{
    admin=new pg.Pool({connectionString:url});await admin.query(`CREATE SCHEMA ${schema}`);
    pool=new pg.Pool({connectionString:url,options:`-c search_path=${schema}`,max:10});await migrateExpenses(pool);
    app=Fastify();register(app,{
      pool,
      authenticate:request=>request.headers.authorization?.replace(/^Bearer /,''),
      membership:async(_group,user)=>user===child||(user===creditor&&creditorActive)?member:{...member,active:false},
      guardians:{
        active:async(parentId,childId)=>{
          if(guardianUnavailable) throw new ExpenseError(503,'GUARDIANSHIP_UNAVAILABLE');
          return childId===child&&links.has(parentId);
        },
        parents:async(childId)=>childId===child?activeParents.map(id=>({id,displayName:id===parent?'Parent One':'Parent Two'})):[],
      },
    });await app.ready();
  });
  beforeEach(async()=>{
    await pool.query('TRUNCATE expense_parent_decision_receipts,expense_parent_payment_requests,expense_payment_reminders,expense_mutation_receipts,expense_confirmation_receipts,expense_settlements,expense_event_outbox,expense_shares,expenses,expense_ledgers');
    await pool.query('UPDATE expense_policy SET enabled=true');
    links.clear();links.add(parent);links.add(parentTwo);activeParents=[parent,parentTwo];
    guardianUnavailable=false;creditorActive=true;
    const seeded=await app.inject({method:'POST',url:`/v1/groups/${group}/expenses`,headers:{authorization:'Bearer '+creditor,'idempotency-key':'parent-expense-seed-001'},payload:{
      description:'Shared food',payerId:creditor,totalMinor:'1000',split:{mode:'equal',userIds:[child,creditor]},
    }});expect(seeded.statusCode).toBe(201);
  });
  afterAll(async()=>{await app?.close();await pool?.end();if(admin){try{await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);}finally{await admin.end();}}});
  function create(amountMinor='500',target=parent,key='parent-request-key-0001'){
    return app.inject({method:'POST',url:`/v1/groups/${group}/parent-payment-requests`,headers:{authorization:'Bearer '+child,'idempotency-key':key},payload:{parentId:target,toUserId:creditor,amountMinor}});
  }
  function decide(id:string,actor=parent,decision:'approve'|'decline'='approve',key='parent-decision-key-0001'){
    return app.inject({method:'POST',url:`/v1/parent-payment-requests/${id}/decision`,headers:{authorization:'Bearer '+actor,'idempotency-key':key},payload:{decision}});
  }
  it('records parent approval as a pending student-to-creditor settlement and changes balances only after creditor confirmation',async()=>{
    const context=await app.inject({url:`/v1/groups/${group}/parent-payment-context`,headers:{authorization:'Bearer '+child}});
    expect(context.json()).toEqual({parents:[{id:parent,displayName:'Parent One'},{id:parentTwo,displayName:'Parent Two'}],currency:'USD'});
    const request=await create();expect(request.statusCode).toBe(201);
    expect(request.json()).toMatchObject({childId:child,parentId:parent,toUserId:creditor,amountMinor:'500',currency:'USD',status:'pending'});
    expect((await app.inject({url:'/v1/parent-payment-requests',headers:{authorization:'Bearer '+parent}})).json().items).toHaveLength(1);
    const before=(await app.inject({url:`/v1/groups/${group}/balances`,headers:{authorization:'Bearer '+child}})).json();
    const approved=await decide(request.json().id);expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({status:'approved',settlementId:expect.any(String)});
    expect((await app.inject({url:`/v1/groups/${group}/balances`,headers:{authorization:'Bearer '+child}})).json()).toEqual(before);
    expect((await pool.query('SELECT from_user_id,to_user_id,status FROM expense_settlements WHERE id=$1',[approved.json().settlementId])).rows[0]).toEqual({from_user_id:child,to_user_id:creditor,status:'pending'});
    expect((await decide(request.json().id,parent,'approve','parent-decision-key-0001')).json()).toEqual(approved.json());
    expect((await decide(request.json().id,parent,'decline','parent-decision-key-0002')).statusCode).toBe(409);
    const confirmed=await app.inject({method:'POST',url:`/v1/groups/${group}/settlements/${approved.json().settlementId}/confirm`,headers:{authorization:'Bearer '+creditor,'idempotency-key':'creditor-confirm-key-001'}});
    expect(confirmed.statusCode).toBe(200);
    expect((await app.inject({url:`/v1/groups/${group}/balances`,headers:{authorization:'Bearer '+child}})).json().suggestedPayments).toEqual([]);
  });

  it('rejects nonparents and outsider data, validates exact debt, and releases withdrawn parent reservations',async()=>{
    expect((await create('501')).statusCode).toBe(409);
    const request=await create('400');expect(request.statusCode).toBe(201);
    expect((await app.inject({url:'/v1/parent-payment-requests',headers:{authorization:'Bearer '+parentTwo}})).json().items).toHaveLength(0);
    expect((await decide(request.json().id,creditor)).statusCode).toBe(404);
    links.delete(parent);activeParents=[parentTwo];
    const next=await create('300',parentTwo,'parent-request-key-0002');
    expect(next.statusCode).toBe(201);
    expect((await decide(request.json().id,parent)).statusCode).toBe(403);
  });

  it('reserves pending requests and makes create retries idempotent',async()=>{
    const first=await create('300',parent,'parent-request-key-0003');expect(first.statusCode).toBe(201);
    expect((await create('300',parentTwo,'parent-request-key-0004')).statusCode).toBe(409);
    expect((await create('300',parent,'parent-request-key-0003')).json()).toEqual(first.json());
    expect((await create('301',parent,'parent-request-key-0003')).statusCode).toBe(409);
  });

  it('serializes competing creates and repeated or conflicting parent decisions',async()=>{
    const responses=await Promise.all([
      create('300',parent,'parallel-create-key-0001'),
      create('300',parentTwo,'parallel-create-key-0002'),
    ]);
    expect(responses.map(response=>response.statusCode).sort()).toEqual([201,409]);
    const request=responses.find(response=>response.statusCode===201)!.json();
    const approvals=await Promise.all([
      decide(request.id,request.parentId,'approve','parallel-decision-key-001'),
      decide(request.id,request.parentId,'approve','parallel-decision-key-001'),
    ]);
    expect(approvals.map(response=>response.statusCode)).toEqual([200,200]);
    expect(approvals[0].json()).toEqual(approvals[1].json());
    expect((await pool.query('SELECT count(*)::int AS count FROM expense_settlements')).rows[0].count).toBe(1);
    expect((await decide(request.id,request.parentId,'decline','parallel-decision-key-001')).json().code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('binds pagination to the account and mode and validates inputs before mutation',async()=>{
    for(let index=0;index<3;index++) expect((await create('100',parent,'pagination-request-key-000'+index)).statusCode).toBe(201);
    const first=(await app.inject({url:'/v1/parent-payment-requests?limit=1',headers:{authorization:'Bearer '+parent}})).json();
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toEqual(expect.any(String));
    const cursor=encodeURIComponent(first.nextCursor);
    const next=await app.inject({url:'/v1/parent-payment-requests?limit=1&cursor='+cursor,headers:{authorization:'Bearer '+parent}});
    expect(next.json().items[0].id).not.toBe(first.items[0].id);
    expect((await app.inject({url:'/v1/parent-payment-requests?cursor='+cursor,headers:{authorization:'Bearer '+parentTwo}})).statusCode).toBe(400);
    expect((await app.inject({url:`/v1/groups/${group}/parent-payment-requests?cursor=`+cursor,headers:{authorization:'Bearer '+child}})).statusCode).toBe(400);
    for(const query of ['limit=0','limit=101','limit=1%0A','cursor=bad!','extra=1']) {
      expect((await app.inject({url:'/v1/parent-payment-requests?'+query,headers:{authorization:'Bearer '+parent}})).statusCode).toBe(400);
    }
    for(const amount of ['0','-1','1.5','1\n','1000000000000000000']) expect((await create(amount,parent,'invalid-request-key-0001')).statusCode).toBe(400);
    expect((await app.inject({url:'/v1/parent-payment-requests'})).statusCode).toBe(401);
  });

  it('fails closed for withdrawal, lost creditor membership, dependency failure and policy disablement',async()=>{
    const request=(await create('100')).json();
    guardianUnavailable=true;
    expect((await decide(request.id)).statusCode).toBe(503);
    expect((await app.inject({url:'/v1/parent-payment-requests',headers:{authorization:'Bearer '+parent}})).statusCode).toBe(503);
    guardianUnavailable=false;creditorActive=false;
    expect((await decide(request.id)).statusCode).toBe(403);
    expect((await app.inject({url:'/v1/parent-payment-requests',headers:{authorization:'Bearer '+parent}})).json().items).toEqual([]);
    creditorActive=true;
    await pool.query('UPDATE expense_policy SET enabled=false');
    expect((await decide(request.id)).statusCode).toBe(403);
    expect((await pool.query('SELECT count(*)::int AS count FROM expense_settlements')).rows[0].count).toBe(0);
  });

  it('requires the parent-request schema before declaring the database ready',async()=>{
    await expect(checkExpenseDatabase(pool)).resolves.toBeUndefined();
    await pool.query('ALTER TABLE expense_parent_decision_receipts RENAME TO missing_parent_receipts');
    try { await expect(checkExpenseDatabase(pool)).rejects.toThrow('Expense schema unavailable'); }
    finally { await pool.query('ALTER TABLE missing_parent_receipts RENAME TO expense_parent_decision_receipts'); }
  });

  it('rechecks debt after an expense is deleted and keeps the request history',async()=>{
    const request=(await create('300')).json();
    const listed=await app.inject({url:`/v1/groups/${group}/expenses`,headers:{authorization:'Bearer '+creditor}});
    const expenseId=listed.json().items[0].id;
    const deleted=await app.inject({method:'DELETE',url:`/v1/groups/${group}/expenses/${expenseId}`,headers:{authorization:'Bearer '+creditor,'idempotency-key':'delete-before-parent-001'}});
    expect(deleted.statusCode).toBe(200);
    expect((await decide(request.id)).json().code).toBe('PAYMENT_EXCEEDS_SUGGESTED_DEBT');
    expect((await pool.query('SELECT count(*)::int AS count FROM expense_settlements')).rows[0].count).toBe(0);
    expect((await app.inject({url:`/v1/groups/${group}/parent-payment-requests`,headers:{authorization:'Bearer '+child}})).json().items).toHaveLength(1);
  });

  it('serializes parent approval against deleting the underlying expense',async()=>{
    const request=(await create()).json();
    const listed=await app.inject({url:`/v1/groups/${group}/expenses`,headers:{authorization:'Bearer '+creditor}});
    const expenseId=listed.json().items[0].id;
    const [deleted,approved]=await Promise.all([
      app.inject({method:'DELETE',url:`/v1/groups/${group}/expenses/${expenseId}`,headers:{authorization:'Bearer '+creditor,'idempotency-key':'delete-versus-parent-001'}}),
      decide(request.id),
    ]);
    expect([deleted.statusCode,approved.statusCode].sort()).toEqual([200,409]);
    const count=(await pool.query('SELECT count(*)::int AS count FROM expense_settlements')).rows[0].count;
    expect(count).toBe(approved.statusCode===200?1:0);
  });
});
