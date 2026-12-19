'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createSimulationGateway}=require('../lib/orq-gateway/gateway');
const {anchor,simulatedPlan}=require('../lib/orq-planner/pilot');
const {collectPilotContext,pilotRequest}=require('../lib/orq-context/pilot');

const START=1_800_000_000_000;
const range=(a,b)=>({startLine:a,endLine:b,text:Array(b-a+1).fill('synthetic source').join('\n')});
function fixture() {
  const context={schema:'orqarq.context.v1',manifestId:anchor.manifestId,
    repository:anchor.repository,revision:anchor.revision,
    issue:{id:anchor.issueId,acceptanceCriteria:['critério fictício']},
    policy:{purpose:'plan-only',sourceTrust:'untrusted-data',tools:[],writes:false,approvedPaidCalls:false},
    files:[
      {path:'index.html',ranges:[[5,5],[60,70],[105,105],[191,195],[231,252]].map(x=>range(...x))},
      {path:'api/linear.js',ranges:[range(5,32)]},
      {path:'theme.css',ranges:[range(176,186)]}
    ]};
  return {context,serialized:JSON.stringify(context)};
}
const reply=(usage={inputTokens:100,outputTokens:100})=>({kind:'success',
  outputText:JSON.stringify(simulatedPlan()),usage});
function setup(opts={}) {
  let t=START;
  const calls={anthropic:0,openai:0};
  const transport=p=>async(req,options)=>{
    calls[p]++;
    assert.equal(req.mode,'simulation');assert.deepEqual(req.tools,[]);
    assert.equal(options.provider,p);assert.equal(typeof options.model,'string');
    return (opts.transports?.[p]??(()=>reply()))(req,options);
  };
  const wallet=(balanceMicros,extras={})=>({balanceMicros,observedAt:t,expiresAt:t+86400000,...extras});
  const g=createSimulationGateway({
    wallets:{anthropic:wallet(opts.a??100000,opts.aExtras),
      openai:wallet(opts.o??50000,opts.oExtras)},
    budgetMicros:opts.budget??200000,clock:()=>t,maxAgeMs:opts.maxAgeMs??10000,
    approvalTtlMs:opts.ttl??1000,limits:opts.limits,
    transports:{anthropic:transport('anthropic'),openai:transport('openai')}});
  return {g,calls,wallet,advance:n=>{t+=n;}};
}
const auto={mode:'auto'},manual=model=>({mode:'manual',model});
const approve=(g,choice=auto)=>{const r=g.requestSelection(choice);assert.equal(r.code,'AWAITING_APPROVAL');
  assert.equal(g.decide(r.proposal.id,'approve','operator-simulation').code,'READY');return r.proposal;};
const run=(g,id='r1',context=fixture())=>g.run(context,{requestId:id});
function noCalls(calls){assert.deepEqual(calls,{anthropic:0,openai:0});}
test('initial automatic choice requires explicit approval and chooses highest eligible balance',async()=>{
  const {g,calls}=setup();
  assert.equal((await run(g)).code,'PAUSED');
  const r=g.requestSelection(auto);
  assert.equal(r.proposal.to.provider,'anthropic');
  assert.equal(r.proposal.maxCostMicros,1600);
  assert.equal((await run(g)).code,'AWAITING_APPROVAL');noCalls(calls);
  assert.equal(g.decide('wrong','approve','operator').code,'INVALID_APPROVAL');noCalls(calls);
  assert.equal(g.decide(r.proposal.id,'approve','operator').code,'READY');
  const result=await run(g);
  assert.equal(result.ok,true);assert.equal(result.provider,'anthropic');
  assert.equal(result.model,'claude-haiku-5-5');assert.equal(result.plan.schema,'orqarq.plan.v1');
  assert.equal(result.cost.amount,0);assert.equal(result.financial.simulatedChargeMicros,60);
  assert.deepEqual(calls,{anthropic:1,openai:0});
  assert.equal(g.view().wallets.anthropic.availableMicros,99940);
  assert.equal(g.view().budget.heldMicros,0);assert.equal(g.view().budget.spentMicros,60);
});
test('reroutes only after fresh confirmation when another wallet becomes larger',async()=>{
  const {g,calls,advance,wallet}=setup();
  approve(g);assert.equal((await run(g)).ok,true);
  advance(1);assert.equal(g.refreshWallet('openai',wallet(200000)).ok,true);
  const r=await run(g,'r2');
  assert.equal(r.code,'AWAITING_APPROVAL');assert.equal(r.proposal.to.provider,'openai');
  assert.equal(r.proposal.from.provider,'anthropic');assert.deepEqual(calls,{anthropic:1,openai:0});
  assert.equal(g.decide(r.proposal.id,'approve','operator').ok,true);
  assert.equal((await run(g,'r2')).provider,'openai');
  assert.deepEqual(calls,{anthropic:1,openai:1});
});
test('denying switch holds queue, user can explicitly retain eligible manual model',async()=>{
  const {g,calls,advance,wallet}=setup();approve(g);advance(1);
  g.refreshWallet('openai',wallet(200000));
  const r=await run(g);
  assert.equal(g.decide(r.proposal.id,'deny','operator').code,'PAUSED');
  assert.equal((await run(g)).code,'PAUSED');noCalls(calls);
  assert.equal(g.requestSelection(manual('claude-haiku-5-5')).code,'READY');
  assert.equal((await run(g)).provider,'anthropic');
});
test('manual choice overrides greater balance, including choice of model within provider',async()=>{
  const seen=[];const {g,calls}=setup({transports:{openai:(_r,opts)=>{seen.push(opts.model);return reply();}}});approve(g,manual('gpt-6.2-sol'));
  assert.equal((await run(g)).model,'gpt-6.2-sol');
  const next=g.requestSelection(manual('gpt-6-luna'));
  assert.equal(next.code,'AWAITING_APPROVAL');assert.equal((await run(g,'r2')).code,'AWAITING_APPROVAL');
  assert.equal(g.decide(next.proposal.id,'approve','operator').ok,true);
  assert.equal((await run(g,'r2')).model,'gpt-6-luna');
  assert.deepEqual(calls,{anthropic:0,openai:2});
  assert.equal(g.view().budget.spentMicros,1260);
  assert.deepEqual(seen,['gpt-6.2-sol','gpt-6-luna']);
});
test('manual unavailable model is blocked and alternative is only a suggestion',async()=>{
  const {g,calls}=setup({o:100});
  const r=g.requestSelection(manual('gpt-6-luna'));
  assert.equal(r.code,'NO_ELIGIBLE_MODEL');assert.equal(r.suggestion.provider,'anthropic');
  assert.equal((await run(g)).code,'PAUSED');noCalls(calls);
});
test('both wallets insufficient or global ceiling too low deny all calls',async()=>{
  for(const opts of [{a:1599,o:1599},{budget:1599}]){
    const {g,calls}=setup(opts);assert.equal(g.requestSelection(auto).code,'NO_ELIGIBLE_MODEL');
    assert.equal((await run(g)).code,'PAUSED');noCalls(calls);
  }
});
test('reservation exactly at boundary and second execution blocked by remaining budget',async()=>{
  const {g,calls}=setup({budget:1600});approve(g);assert.equal((await run(g)).ok,true);
  assert.equal((await run(g,'r2')).code,'NO_ELIGIBLE_MODEL');assert.equal(calls.anthropic,1);
});
test('expired, stale or unknown validity balances are ineligible despite higher credit',()=>{
  for(const extras of [{expiresAt:START},{expiresAt:null},{observedAt:START-10001}]){
    const {g,calls}=setup({aExtras:extras});assert.equal(g.requestSelection(auto).proposal.to.provider,'openai');noCalls(calls);
  }
});
test('stale approval cannot authorize a now-different recommendation',()=>{
  const {g,calls,advance,wallet}=setup();const r=g.requestSelection(auto);
  advance(1);g.refreshWallet('openai',wallet(200000));
  assert.equal(g.decide(r.proposal.id,'approve','operator').code,'PROPOSAL_STALE');noCalls(calls);
});
test('expired and replayed approvals are rejected',()=>{
  const {g,calls,advance}=setup();const r=g.requestSelection(auto);advance(1000);
  assert.equal(g.decide(r.proposal.id,'approve','operator').code,'APPROVAL_EXPIRED');
  assert.equal(g.decide(r.proposal.id,'approve','operator').code,'INVALID_APPROVAL');
  const next=approve(g);assert.equal(g.decide(next.id,'approve','operator').code,'INVALID_APPROVAL');noCalls(calls);
});
test('expired waiting approval is cleared without invoking a provider',async()=>{
  const {g,calls,advance}=setup();g.requestSelection(auto);advance(1000);
  assert.equal((await run(g)).code,'APPROVAL_EXPIRED');assert.equal((await run(g)).code,'PAUSED');noCalls(calls);
});
test('approval is bound to immutable internal proposal, not mutable caller copy',()=>{
  const {g}=setup();const r=g.requestSelection(auto);r.proposal.to.provider='openai';
  assert.equal(g.decide(r.proposal.id,'approve','operator').selection.provider,'anthropic');
});
test('wallet snapshot cannot be replayed to erase simulated consumption',async()=>{
  const {g,wallet}=setup();approve(g);await run(g);
  assert.equal(g.refreshWallet('anthropic',wallet(100000)).code,'STALE_SNAPSHOT');
  assert.equal(g.view().wallets.anthropic.spentMicros,60);
});
test('provider exhaustion with known zero charge pauses and proposes other, never retries',async()=>{
  const {g,calls}=setup({transports:{anthropic:()=>({kind:'insufficient-balance',usage:{inputTokens:0,outputTokens:0},outputText:null})}});
  approve(g);const r=await run(g);
  assert.equal(r.code,'INSUFFICIENT_BALANCE');assert.equal(r.switchProposal.to.provider,'openai');
  assert.equal(g.view().wallets.anthropic.state,'blocked');assert.deepEqual(calls,{anthropic:1,openai:0});
  assert.equal((await run(g,'r2')).code,'AWAITING_APPROVAL');
  g.decide(r.switchProposal.id,'approve','operator');
  assert.equal((await run(g)).code,'DUPLICATE_REQUEST');
  assert.equal((await run(g,'r2')).provider,'openai');
});
test('provider exhaustion with unknown charge holds reserve and blocks both adapters',async()=>{
  const {g,calls}=setup({transports:{anthropic:()=>({kind:'insufficient-balance',usage:null,outputText:null})}});
  approve(g);const r=await run(g);
  assert.equal(r.code,'INSUFFICIENT_BALANCE');assert.equal(r.switchProposal,null);
  assert.equal(g.view().budget.heldMicros,1600);assert.equal(g.view().uncertain,true);
  assert.equal(g.requestSelection(manual('gpt-6-luna')).code,'RECONCILIATION_REQUIRED');
  assert.equal((await run(g,'r2')).code,'RECONCILIATION_REQUIRED');
  assert.deepEqual(calls,{anthropic:1,openai:0});
});
test('rate limiting is distinct from exhaustion and does not silently switch',async()=>{
  const {g,calls}=setup({transports:{anthropic:()=>({kind:'rate-limited',usage:{inputTokens:0,outputTokens:0},outputText:null})}});
  approve(g);const r=await run(g);assert.equal(r.code,'RATE_LIMITED');assert.equal(r.switchProposal,null);
  assert.equal(g.view().wallets.anthropic.state,'estimated');assert.equal((await run(g,'r2')).code,'PAUSED');
  assert.deepEqual(calls,{anthropic:1,openai:0});
});
test('billing uncertainty retains full reservation even when usage is reported',async()=>{
  const {g}=setup({transports:{anthropic:()=>({kind:'billing-uncertain',usage:{inputTokens:1,outputTokens:0},outputText:null})}});
  approve(g);const r=await run(g);assert.equal(r.code,'BILLING_UNCERTAIN');assert.equal(r.financial.simulatedChargeMicros,null);
  assert.equal(g.view().budget.heldMicros,1600);
});
test('global lock prevents concurrent calls, wallet edits and model changes',async()=>{
  let finish;
  const {g,calls,advance,wallet}=setup({transports:{anthropic:()=>new Promise(r=>{finish=r;})}});
  approve(g);const first=run(g);await new Promise(r=>setImmediate(r));
  assert.equal(g.view().budget.heldMicros,1600);
  assert.equal((await run(g,'r2')).code,'BUSY');
  assert.equal(g.requestSelection(manual('gpt-6-luna')).code,'BUSY');
  advance(1);assert.equal(g.refreshWallet('openai',wallet(200000)).code,'BUSY');
  finish(reply());assert.equal((await first).ok,true);assert.deepEqual(calls,{anthropic:1,openai:0});
});
test('timeout ignoring cancellation retains reservation, blocks across providers',async()=>{
  let finish;
  const {g,calls}=setup({limits:{timeoutMs:20},transports:{anthropic:()=>new Promise(r=>{finish=r;})}});
  approve(g);assert.equal((await run(g)).code,'TIMEOUT');
  assert.equal(g.view().uncertain,true);assert.equal(g.view().budget.heldMicros,1600);
  assert.equal(g.requestSelection(manual('gpt-6-luna')).code,'RECONCILIATION_REQUIRED');
  assert.equal((await run(g,'r2')).code,'RECONCILIATION_REQUIRED');
  finish(reply());await new Promise(r=>setImmediate(r));
  assert.equal((await run(g,'r2')).code,'RECONCILIATION_REQUIRED');assert.deepEqual(calls,{anthropic:1,openai:0});
});
test('invalid context fails locally with zero synthetic charge, cannot retry same id',async()=>{
  const {g,calls}=setup();approve(g);
  assert.equal((await run(g,'r1',{})).code,'INVALID_CONTEXT');
  assert.equal(g.view().budget.heldMicros,0);assert.equal(g.view().budget.spentMicros,0);noCalls(calls);
  assert.equal((await run(g)).code,'DUPLICATE_REQUEST');
});
test('caller cannot inject provider, tools, real model, or extra execution parameters',async()=>{
  const {g,calls}=setup();
  assert.equal(g.requestSelection(manual('unknown-model')).code,'INVALID_SELECTION');
  assert.equal(g.requestSelection({mode:'auto',provider:'openai'}).code,'INVALID_SELECTION');
  approve(g);assert.equal((await g.run(fixture(),{requestId:'r1',provider:'openai'})).code,'INVALID_REQUEST');
  assert.equal((await g.run(fixture(),null)).code,'INVALID_REQUEST');noCalls(calls);
});
test('private offline integration: frozen real context through both simulated providers', {
  skip:!process.env.ORQ_CONTEXT_SNAPSHOT_DIR
},async t=>{
  const dir=path.resolve(process.env.ORQ_CONTEXT_SNAPSHOT_DIR);
  const issues=JSON.parse(await fs.readFile(path.join(dir,'issues.json'),'utf8'));
  const context=await collectPilotContext(pilotRequest,{
    async readIssue({issueId}){return issues.find(x=>x.id===issueId);},
    async readDependencyStatus({issueId}){return issues.find(x=>x.id===issueId);},
    async readSource({path:file}){return fs.readFile(path.join(dir,file));}
  });
  const wallet=balanceMicros=>({balanceMicros,observedAt:START,expiresAt:START+86400000});
  const g=createSimulationGateway({wallets:{anthropic:wallet(100000),openai:wallet(50000)},budgetMicros:200000,clock:()=>START});
  approve(g);
  const a=await run(g,'real-a',context);assert.equal(a.ok,true,a.code);
  approve(g,manual('gpt-6-luna'));
  const b=await run(g,'real-b',context);assert.equal(b.ok,true,b.code);
  assert.deepEqual(a.plan,b.plan);assert.equal(a.provider,'anthropic');assert.equal(b.provider,'openai');assert.equal(a.cost.amount,0);assert.equal(b.cost.amount,0);assert.equal(g.view().budget.heldMicros,0);
  t.diagnostic('Both simulated providers validated the frozen context; real API cost USD 0.');
});

test('default wire adapters: auto selection, manual override, confirmation, no real expense',async()=>{
  let t=START;
  const wallet=balanceMicros=>({balanceMicros,observedAt:t,expiresAt:t+86400000});
  const g=createSimulationGateway({wallets:{anthropic:wallet(100000),openai:wallet(50000)},budgetMicros:200000,clock:()=>t});
  assert.equal((await run(g)).code,'PAUSED');
  approve(g);
  const a=await run(g,'a');assert.equal(a.ok,true,a.code);assert.equal(a.provider,'anthropic');assert.equal(a.cost.amount,0);
  t++;
  assert.equal(g.refreshWallet('openai',wallet(200000)).ok,true);
  const r=await run(g,'b');assert.equal(r.code,'AWAITING_APPROVAL');assert.equal(r.proposal.to.provider,'openai');
  assert.equal((await run(g,'b')).code,'AWAITING_APPROVAL');
  assert.equal(g.decide(r.proposal.id,'approve','operator-simulation').code,'READY');
  const b=await run(g,'b');assert.equal(b.ok,true,b.code);assert.equal(b.provider,'openai');
  assert.equal(b.cost.amount,0);assert.deepEqual(a.plan,b.plan);
  assert.equal(g.view().budget.heldMicros,0);
  assert.equal(g.view().budget.spentMicros,a.financial.simulatedChargeMicros+b.financial.simulatedChargeMicros);
  approve(g,manual('claude-sonnet-5-5'));
  const c=await run(g,'c');assert.equal(c.ok,true,c.code);assert.equal(c.model,'claude-sonnet-5-5');assert.equal(c.cost.amount,0);
});
