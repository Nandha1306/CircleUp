import { describe, expect, it, vi } from 'vitest';
import { createParentPaymentApi, parentPaymentKey, ParentPaymentError } from '../packages/expenses-ui/parent-payments-api';
import { formatCurrency, formatInputAmount } from '../packages/expenses-ui/form';
import type { MemberSessionAccess } from '../packages/member-ui/session';

const userId='aaaaaaaa-0000-4000-8000-000000000001';
const sessionId='session-00000000000000000001';
function session(identity:{userId:string;sessionId:string}|undefined={userId,sessionId}):MemberSessionAccess {
  return {identity:identity?{...identity,email:'',expiresAt:0}:undefined,access:async()=> 'test-token'} as MemberSessionAccess;
}

describe('parent payment API client',()=>{
  it('shows minor units at the selected currency precision without floating point',()=>{
    expect(formatCurrency('100','INR')).toBe('INR 1.00');
    expect(formatInputAmount('100','INR')).toBe('1.00');
    expect(formatInputAmount('12','JPY')).toBe('12');
  });
  it('sends the approved route, body and stable idempotency header',async()=>{
    const fetch=vi.fn(async()=>new Response(JSON.stringify({id:'request'}),{status:201,headers:{'Content-Type':'application/json'}}));
    const api=createParentPaymentApi({origin:'https://circle.test/',session:session(),fetch});
    await api.create('group-id',{parentId:'parent-id',toUserId:'creditor-id',amountMinor:'505'},'parent-payment-key');
    expect(fetch).toHaveBeenCalledWith('https://circle.test/v1/groups/group-id/parent-payment-requests',expect.objectContaining({
      method:'POST',credentials:'omit',cache:'no-store',
      headers:{Authorization:'Bearer test-token','Content-Type':'application/json','Idempotency-Key':'parent-payment-key'},
      body:JSON.stringify({parentId:'parent-id',toUserId:'creditor-id',amountMinor:'505'}),
    }));
  });

  it('rejects a response after the signed-in account changes',async()=>{
    let resolve!: (response:Response)=>void;
    const fetch=vi.fn(()=>new Promise<Response>(done=>{resolve=done;}));
    const mutable={current:session()};
    const accessSession={get identity(){return mutable.current.identity;},access:async()=> 'test-token'} as MemberSessionAccess;
    const api=createParentPaymentApi({origin:'https://circle.test',session:accessSession,fetch});
    const result=api.inbox();
    await Promise.resolve();
    mutable.current=session({userId:'bbbbbbbb-0000-4000-8000-000000000002',sessionId:'session-other'});
    resolve(new Response(JSON.stringify({items:[]}),{status:200}));
    await expect(result).rejects.toMatchObject({status:401});
  });

  it('keeps conflict status visible to the parent inbox and creates a nonempty retry key',async()=>{
    const api=createParentPaymentApi({origin:'https://circle.test',session:session(),fetch:async()=>new Response(null,{status:409})});
    await expect(api.decide('request-id','approve','parent-payment-key')).rejects.toBeInstanceOf(ParentPaymentError);
    expect(parentPaymentKey().length).toBeGreaterThan(10);
  });
});
