'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPreviewService,listen}=require('../dev/gateway-preview/server');

const post=(service,action,extra={})=>service.action({session:service.view().session,action,...extra});
async function approve(service,choice={mode:'auto'}){
  const r=await post(service,'select',{choice});assert.equal(r.code,'AWAITING_APPROVAL');
  const pending=service.view().pending;
  const a=await post(service,'decide',{proposalId:pending.id,decision:'approve'});
  assert.equal(a.code,'READY');
}
test('preview service uses only synthetic balances and requires first approval',async()=>{
  const s=createPreviewService();
  assert.equal(s.view().wallets.anthropic.balanceMicros,15000000);
  assert.equal(s.view().wallets.openai.balanceMicros,5000000);
  assert.equal((await post(s,'run',{requestId:'x',scenario:'normal'})).code,'PAUSED');
  await approve(s);
  const r=await post(s,'run',{requestId:'x',scenario:'normal'});
  assert.equal(r.ok,true);assert.equal(r.provider,'anthropic');assert.equal(r.cost.amount,0);
  assert(!('plan'in r));assert(!('usage'in r));
  assert.deepEqual(s.view().transportCalls,{anthropic:1,openai:0});
});
test('preview shows actual gateway approval on exhausted synthetic balance, no call until approval',async()=>{
  const s=createPreviewService();await approve(s);
  const r=await post(s,'run',{requestId:'a',scenario:'credit'});
  assert.equal(r.code,'INSUFFICIENT_BALANCE');assert.equal(s.view().pending.to.provider,'openai');
  assert.deepEqual(s.view().transportCalls,{anthropic:1,openai:0});
  assert.equal((await post(s,'run',{requestId:'b',scenario:'normal'})).code,'AWAITING_APPROVAL');
  const id=s.view().pending.id;
  assert.equal((await post(s,'decide',{proposalId:id,decision:'deny'})).code,'PAUSED');
  assert.equal((await post(s,'run',{requestId:'b',scenario:'normal'})).code,'PAUSED');
  await approve(s,{mode:'manual',model:'gpt-6-luna'});
  const rr=await post(s,'run',{requestId:'b',scenario:'normal'});
  assert.equal(rr.provider,'openai');assert.deepEqual(s.view().transportCalls,{anthropic:1,openai:1});
});
test('wallet depletion simulation creates proposal without consuming an adapter call',async()=>{
  const s=createPreviewService();await approve(s);
  const r=await post(s,'deplete');
  assert.equal(r.code,'AWAITING_APPROVAL');assert.equal(s.view().pending.to.provider,'openai');
  assert.equal(s.view().wallets.anthropic.availableMicros,0);
  assert.deepEqual(s.view().transportCalls,{anthropic:0,openai:0});
});
test('unknown charge blocks both adapters; reset only restarts fixture and old session cannot act',async()=>{
  const s=createPreviewService();await approve(s);
  assert.equal((await post(s,'run',{requestId:'a',scenario:'uncertain'})).code,'BILLING_UNCERTAIN');
  assert.equal(s.view().uncertain,true);assert(s.view().budget.heldMicros>0);
  assert.equal((await post(s,'select',{choice:{mode:'manual',model:'gpt-6-luna'}})).code,'RECONCILIATION_REQUIRED');
  const old=s.view().session;
  assert.equal((await post(s,'reset')).code,'RESET');
  assert.equal(s.view().uncertain,false);assert.deepEqual(s.view().transportCalls,{anthropic:0,openai:0});
  assert.equal((await s.action({session:old,action:'select',choice:{mode:'auto'}})).code,'STALE_SESSION');
});
test('preview refuses extra properties, forged actor, model or non-scenario action',async()=>{
  const s=createPreviewService();
  assert.equal((await post(s,'select',{choice:{mode:'manual',model:'invalid'}})).code,'INVALID_SELECTION');
  assert.equal((await post(s,'run',{requestId:'a',scenario:'normal',provider:'openai'})).code,'INVALID_REQUEST');
  assert.equal((await post(s,'decide',{proposalId:'fake',decision:'approve',actor:'fake'})).code,'INVALID_REQUEST');
  assert.equal((await post(s,'connect')).code,'INVALID_REQUEST');
});
test('HTTP preview is loopback-only; strict routes, nonce, origin, CSP, request validation',async t=>{
  const server=await listen();t.after(()=>new Promise(resolve=>server.close(resolve)));
  assert.equal(server.address().address,'127.0.0.1');
  const url='http://127.0.0.1:'+server.address().port;
  const r=await fetch(url+'/');
  assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.match(await r.text(),/PRÉVIA LOCAL/);
  for(const route of ['/selector.js','/selector.css','/preview.js','/preview.css']){
    assert.equal((await fetch(url+route)).status,200);
  }
  for(const route of ['/api/linear','/.private-snapshot/issues.json','/lib/orq-gateway/gateway.js','/index.html']){
    assert.equal((await fetch(url+route)).status,404);
  }
  const state=await (await fetch(url+'/api/demo/state')).json();
  const body=JSON.stringify({session:state.state.session,action:'select',choice:{mode:'auto'}});
  const base={method:'POST',headers:{'Content-Type':'application/json'},body};
  assert.equal((await fetch(url+'/api/demo/action',base)).status,403);
  assert.equal((await fetch(url+'/api/demo/action',{...base,headers:{...base.headers,Origin:'https://external.invalid','X-Orq-Demo-Nonce':state.nonce}})).status,403);
  const headers={...base.headers,Origin:url,'X-Orq-Demo-Nonce':state.nonce};
  const good=await fetch(url+'/api/demo/action',{...base,headers});
  assert.equal(good.status,200);const data=await good.json();assert.equal(data.result.code,'AWAITING_APPROVAL');
  assert.equal((await fetch(url+'/api/demo/action',{...base,headers,body:'x'.repeat(4097)})).status,413);
  assert.equal((await fetch(url+'/api/demo/action',{...base,headers,body:'{'})).status,400);
});
