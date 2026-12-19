'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createOpenAITransport}=require('../server/openai/transport.cjs');
const {hash}=require('../lib/orq-billing/provider-contract');
const {demoContext}=require('../dev/gateway-preview/fixture');
const ctx=demoContext();
const model='gpt-6-luna';
const key='sk-fixture-not-a-secret';
const env={ORQ_OPENAI_ENABLED:'yes',OPENAI_API_KEY:key,OPENAI_PROJECT_ID:'proj_fixture'};
const reply=()=>({id:'resp_fixture',model,status:'completed',service_tier:'default',
  usage:{input_tokens:100,output_tokens:30,input_tokens_details:{cached_tokens:0}},
  output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify({schema:'orqarq.plan.v1',objective:'synthetic'})}]}]});
const response=(body=reply(),status=200)=>new Response(JSON.stringify(body),{status,headers:{'x-request-id':'req_fixture'}});
function setUp(overrides={}){
  const calls=[],used=new Set();
  const defaultLedger={
    async claimPaid(b){calls.push(['claim',b]);
      if(used.has(b.requestId))return {status:'DUPLICATE'};
      used.add(b.requestId);
      return {status:'CLAIMED_PAID',...b,reservedMicros:1000,expiresAtMs:Date.now()+5000};
    },
    async recordProviderReceipt(b,r){calls.push(['receipt',b,r]);return 'HELD';}
  };
  const transport=createOpenAITransport({env,paidLedger:defaultLedger,fetchImpl:async(url,o)=>{calls.push(['send',url,o]);return response();},...overrides});
  const desc=transport.describe(ctx,model);
  return {transport,calls,options:{operatorId:randomUUID(),approvalId:randomUUID(),requestId:randomUUID(),model,bodySha256:desc.bodySha256,inputBound:500}};
}
test('disabled, missing key, and missing real paid ledger never call transport',async()=>{
  for(const [overrides,code] of [[{env:{}},'PAID_DISABLED'],[{env:{ORQ_OPENAI_ENABLED:'yes'}},'KEY_REQUIRED'],[{paidLedger:{reserve(){},claim(){},finish(){}}},'PAID_LEDGER_REQUIRED']]){
    const {transport,calls,options}=setUp(overrides);
    assert.equal((await transport.run(ctx,options)).code,code);
    assert.deepEqual(calls,[]);
  }
});
test('tampered context, model, body and bounds denied before claim',async()=>{
  const {transport,calls,options}=setUp();
  assert.equal((await transport.run({...ctx,serialized:'{}'},options)).code,'INVALID_CONTEXT_OR_ROUTE');
  assert.equal((await transport.run(ctx,{...options,model:'other'})).code,'INVALID_CONTEXT_OR_ROUTE');
  assert.equal((await transport.run(ctx,{...options,bodySha256:'a'.repeat(64)})).code,'BODY_MISMATCH');
  assert.equal((await transport.run(ctx,{...options,inputBound:8001})).code,'INVALID_BINDING');
  assert.deepEqual(calls,[]);
});
test('single fixed endpoint, exact approved body, no tools, no store; receipt held, no duplicate dispatch',async()=>{
  const {transport,calls,options}=setUp();
  const r=await transport.run(ctx,options);
  assert.equal(r.ok,true);assert.equal(r.financialState,'held-for-reconciliation');assert.equal(r.chargeCertain,false);
  assert.deepEqual(calls.map(c=>c[0]),['claim','send','receipt']);
  const [,url,o]=calls[1],claim=calls[0][1],body=JSON.parse(o.body);
  assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(o.method,'POST');
  assert.equal(o.headers.authorization,'Bearer '+key);assert.equal(o.headers['OpenAI-Project'],'proj_fixture');assert.equal(claim.credentialSha256,hash(key));assert.equal(o.redirect,'error');
  assert.equal(hash(o.body),claim.bodySha256);assert.deepEqual(body.tools,[]);assert.equal(body.store,false);assert.equal(body.stream,false);
  assert.equal(calls[2][1],claim);assert.equal(calls[2][2].providerRequestId,'req_fixture');assert.equal(calls[2][2].usage.inputTokens,100);
  assert.ok(!JSON.stringify(calls[2]).includes(key));assert.ok(!JSON.stringify(r).includes(key));
  assert.ok(!JSON.stringify(calls[2]).includes('synthetic source'));
  await transport.run(ctx,options);
  assert.equal(calls.filter(c=>c[0]==='send').length,1);
});
test('denied, mismatched, or expired claims do not dispatch',async()=>{
  for(const claimPaid of [async()=>({status:'DENIED'}),async b=>({status:'CLAIMED_PAID',...b,bodySha256:'a'.repeat(64),reservedMicros:1,expiresAtMs:Date.now()+10000}),async b=>({status:'CLAIMED_PAID',...b,reservedMicros:1,expiresAtMs:Date.now()-1}),async()=>{throw Error('private db');}]){
    const {transport,calls,options}=setUp({paidLedger:{claimPaid,recordProviderReceipt(){throw Error('should not call');}}});
    assert.equal((await transport.run(ctx,options)).ok,false);assert.deepEqual(calls,[]);
  }
});
test('provider 429, uncertain timeout and malformed reply are held, no retry or fallback',async()=>{
  for(const [fetchImpl,code] of [[async()=>response({error:{code:'insufficient_quota',message:'private'}},429),'INSUFFICIENT_BALANCE'],[async()=>{throw Error('private network');},'PROVIDER_RESPONSE_UNCERTAIN'],[async()=>new Response('bad JSON'),'PROVIDER_RESPONSE_UNCERTAIN'],[async()=>new Response('x'.repeat(65537)),'PROVIDER_RESPONSE_UNCERTAIN']]){
    let count=0;const {transport,calls,options}=setUp({fetchImpl:async(...args)=>{count++;return fetchImpl(...args);}});
    const r=await transport.run(ctx,options);
    assert.equal(r.code,code);assert.equal(r.ok,false);assert.equal(r.financialState,'held-for-reconciliation');assert.equal(r.candidateText,null);assert.equal(count,1);
    assert.deepEqual(calls.map(c=>c[0]),['claim','receipt']);assert.ok(!JSON.stringify(r).includes('private'));
  }
});
test('reported input exceeding approved bound cannot yield candidate',async()=>{
  const {transport,options}=setUp();
  const r=await transport.run(ctx,{...options,inputBound:99});
  assert.equal(r.code,'INPUT_BOUND_EXCEEDED');assert.equal(r.candidateText,null);assert.equal(r.financialState,'held-for-reconciliation');
});
test('receipt acknowledgement lost never returns candidate or makes another request',async()=>{
  let sent=0;
  const {transport,options}=setUp({fetchImpl:async()=>{sent++;return response();},paidLedger:{
    claimPaid:async b=>({status:'CLAIMED_PAID',...b,reservedMicros:1000,expiresAtMs:Date.now()+10000}),
    recordProviderReceipt:async()=>{throw Error('secret');}
  }});
  const r=await transport.run(ctx,options);assert.equal(r.code,'RECEIPT_UNCERTAIN');assert.equal(r.candidateText,undefined);assert.equal(sent,1);
});
