'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createSimulationClient,MAX_LIMITS}=require('../lib/orq-planner/client');
const {simulatedPlan,officialSimulation,anchor,runPilotPlanning}=require('../lib/orq-planner/pilot');

const resultOf=c=>({context:c,serialized:JSON.stringify(c)});
const range=(a,b)=>({startLine:a,endLine:b,text:Array(b-a+1).fill('synthetic source').join('\n')});
function contextFixture() {
  const c={schema:'orqarq.context.v1',manifestId:anchor.manifestId,
    repository:anchor.repository,revision:anchor.revision,
    issue:{id:anchor.issueId,acceptanceCriteria:['critério fictício']},
    policy:{purpose:'plan-only',sourceTrust:'untrusted-data',tools:[],writes:false,approvedPaidCalls:false},
    files:[
      {path:'index.html',ranges:[[5,5],[60,70],[105,105],[191,195],[231,252]].map(x=>range(...x))},
      {path:'api/linear.js',ranges:[range(5,32)]},
      {path:'theme.css',ranges:[range(176,186)]}
    ]};
  return resultOf(c);
}
const reply=(p=simulatedPlan(),usage={inputTokens:100,outputTokens:100})=>
  ({kind:'success',outputText:JSON.stringify(p),usage});
function client(simulate=officialSimulation,limits) {return createSimulationClient({anchor,simulate,limits});}
const code=(result,expected)=>{
  assert.equal(result.ok,false);
  assert.equal(result.code,expected);
  assert.equal(result.plan,null);
  assert.equal(result.cost.amount,0);
};

test('official simulated plan validates all references and has explicit zero real cost',async()=>{
  const r=await client().plan(contextFixture());
  assert.equal(r.ok,true);
  assert.equal(r.mode,'simulation');
  assert.equal(r.provider,'simulated');
  assert.equal(r.plan.schema,'orqarq.plan.v1');
  assert.equal(r.plan.states.length,5);
  assert.equal(r.usage.kind,'simulated-reported');
  assert.equal(r.cost.kind,'simulated-zero');
  assert.equal(r.cost.amount,0);
  assert(Object.isFrozen(r.plan.changes));
});
test('adapter receives fixed data contract, no tools, credentials or action capabilities',async()=>{
  let calls=0;
  const r=await client(async(req,{signal})=>{
    calls++;
    assert.equal(req.mode,'simulation');
    assert.deepEqual(req.tools,[]);
    assert.equal(req.sourceTrust,'untrusted-data');
    assert.equal(req.maxOutputTokens,MAX_LIMITS.outputTokens);
    assert.equal(signal.aborted,false);
    assert.equal(Object.keys(req).some(k=>/key|credential|api|toolCall/i.test(k)),false);
    assert.equal(typeof req.data,'string');
    assert(Object.isFrozen(req));
    assert.equal(req.responseSchema.additionalProperties,false);
    const refSchema=req.responseSchema.properties.changes.items.properties.evidence.items;
    assert.deepEqual(refSchema.properties.path.enum,['index.html','api/linear.js','theme.css']);
    assert(Object.isFrozen(refSchema));
    return reply();
  }).plan(contextFixture());
  assert.equal(r.ok,true);
  assert.equal(calls,1);
});
for(const [label,alter,expected] of [
  ['extra tools',c=>{c.policy.tools=['write'];},'INVALID_CONTEXT_POLICY'],
  ['write flag',c=>{c.policy.writes=true;},'INVALID_CONTEXT_POLICY'],
  ['paid flag',c=>{c.policy.approvedPaidCalls=true;},'INVALID_CONTEXT_POLICY'],
  ['different revision',c=>{c.revision='HEAD';},'INVALID_CONTEXT_POLICY'],
  ['other issue',c=>{c.issue.id='EDE-1';},'INVALID_CONTEXT_POLICY'],
  ['other repository',c=>{c.repository='other/repository';},'INVALID_CONTEXT_POLICY'],
  ['invalid range',c=>{c.files[0].ranges[0].endLine=1;},'INVALID_CONTEXT'],
  ['duplicate file',c=>{c.files[1].path=c.files[0].path;},'INVALID_CONTEXT']
]) {
  test(label+' rejected before provider invocation',async()=>{
    let calls=0; const f=contextFixture();alter(f.context);const x=resultOf(f.context);
    code(await client(async()=>{calls++;return reply();}).plan(x),expected);
    assert.equal(calls,0);
  });
}
test('tampered in-memory context and caller-declared provider rejected',async()=>{
  let calls=0;const c=client(async()=>{calls++;return reply();});const f=contextFixture();
  f.context.issue.acceptanceCriteria.push('tampered');
  code(await c.plan(f),'INVALID_CONTEXT');
  code(await c.plan(contextFixture(),{provider:'real',model:'any'}),'INVALID_REQUEST');
  assert.equal(calls,0);
  code(await runPilotPlanning({provider:'real'}),'INVALID_REQUEST');
});
test('input byte cap denies provider invocation, and trusted limits cannot be raised',async()=>{
  let calls=0;
  code(await client(async()=>{calls++;return reply();},{inputBytes:64}).plan(contextFixture()),'INVALID_CONTEXT');
  assert.equal(calls,0);
  assert.throws(()=>client(officialSimulation,{outputTokens:MAX_LIMITS.outputTokens+1}),{code:'INVALID_LIMITS'});
});
for(const [label,kind,expected] of [
  ['incomplete','incomplete','INCOMPLETE_RESPONSE'],
  ['unavailable','unavailable','PROVIDER_UNAVAILABLE'],
  ['no balance','insufficient-balance','INSUFFICIENT_BALANCE']
]) {
  test(label+' result preserves known simulated usage and never retries',async()=>{
    let calls=0;const r=await client(async()=>{calls++;return {kind,outputText:null,usage:{inputTokens:8,outputTokens:0}};}).plan(contextFixture());
    code(r,expected);assert.equal(r.usage.inputTokens,8);assert.equal(calls,1);
  });
}
test('provider exception is sanitized, no retries or invented usage',async()=>{
  let calls=0;
  const r=await client(async()=>{calls++;throw Error('sensitive upstream message');}).plan(contextFixture());
  code(r,'PROVIDER_UNAVAILABLE');assert.equal(calls,1);assert.equal(r.usage,null);
  assert.equal(JSON.stringify(r).includes('sensitive'),false);
});
test('missing usage is not treated as zero on an apparently successful response',async()=>{
  const r=await client(async()=>reply(simulatedPlan(),null)).plan(contextFixture());
  code(r,'INCOMPLETE_RESPONSE');assert.equal(r.usage,null);
});
test('token limit exceeded rejects plan but preserves provider-reported simulated units',async()=>{
  const r=await client(async()=>reply(simulatedPlan(),{inputTokens:9,outputTokens:42}),{outputTokens:40}).plan(contextFixture());
  code(r,'TOKEN_LIMIT_EXCEEDED');assert.equal(r.usage.outputTokens,42);
});
test('output byte limit checked before plan parsing and retains known usage',async()=>{
  const r=await client(async()=>reply(),{outputBytes:100}).plan(contextFixture());
  code(r,'OUTPUT_LIMIT_EXCEEDED');assert.equal(r.usage.outputTokens,100);
});
test('invalid usage is rejected without reporting invented usage',async()=>{
  const r=await client(async()=>reply(simulatedPlan(),{inputTokens:-1,outputTokens:2})).plan(contextFixture());
  code(r,'INVALID_USAGE');assert.equal(r.usage,null);
});
test('malformed response or unexpected transport tool call rejected',async()=>{
  code(await client(async()=>({...reply(),toolCalls:[{action:'write'}]})).plan(contextFixture()),'INVALID_PROVIDER_RESPONSE');
  code(await client(async()=>({...reply(),outputText:'{bad json'})).plan(contextFixture()),'INVALID_PLAN_JSON');
});
for(const [label,mutate,expected] of [
  ['missing plan section',p=>{delete p.rollback;},'INVALID_PLAN_SCHEMA'],
  ['unexpected action field',p=>{p.actions=['commit'];},'INVALID_PLAN_SCHEMA'],
  ['unapproved file',p=>{p.changes[0].evidence[0].path='.env';},'UNAPPROVED_EVIDENCE'],
  ['unapproved lines',p=>{p.changes[0].evidence[0].startLine=1;},'UNAPPROVED_EVIDENCE'],
  ['duplicated state',p=>{p.states[1].id=p.states[0].id;},'INVALID_PLAN_SCHEMA'],
  ['missing stale behavior',p=>{p.states=p.states.filter(x=>x.id!=='stale');},'INVALID_PLAN_SCHEMA']
]) {
  test(label+' rejected without returning plan',async()=>{
    const p=simulatedPlan();mutate(p);
    const r=await client(async()=>reply(p)).plan(contextFixture());
    code(r,expected);assert.equal(r.usage.outputTokens,100);
  });
}
test('request cancelled before start does not call adapter',async()=>{
  let calls=0;const controller=new AbortController();controller.abort();
  code(await client(async()=>{calls++;return reply();}).plan(contextFixture(),{signal:controller.signal}),'CANCELLED');
  assert.equal(calls,0);
});
test('mid-call cancellation propagates to transport signal',async()=>{
  let transportSignal,ready;
  const started=new Promise(resolve=>{ready=resolve;});
  const c=client(async(req,{signal})=>{
    transportSignal=signal;ready();
    return new Promise(resolve=>signal.addEventListener('abort',()=>resolve({kind:'incomplete',usage:null,outputText:null}),{once:true}));
  });
  const controller=new AbortController();
  const p=c.plan(contextFixture(),{signal:controller.signal});
  await started;controller.abort();
  code(await p,'CANCELLED');assert.equal(transportSignal.aborted,true);
});
test('timeout propagates abort and denies concurrency until ignored cancellation settles',async()=>{
  let resolve,seen,calls=0;
  const c=client(async(req,{signal})=>{
    calls++;seen=signal;return new Promise(r=>{resolve=r;});
  },{timeoutMs:25});
  const p=c.plan(contextFixture());
  await new Promise(r=>setImmediate(r));
  code(await c.plan(contextFixture()),'BUSY');
  code(await p,'TIMEOUT');assert.equal(seen.aborted,true);assert.equal(calls,1);
  code(await c.plan(contextFixture()),'BUSY');assert.equal(calls,1);
  resolve(reply());
  await new Promise(r=>setImmediate(r));
});
test('connected mode is not exposed; collector rejection blocks simulation',async()=>{
  const r=await runPilotPlanning({contextAdapters:{async readIssue(){return null;},async readSource(){throw Error('never read');}}});
  code(r,'CONTEXT_REJECTED');
});

test('private offline integration: real frozen context through simulated planner', {
  skip:!process.env.ORQ_CONTEXT_SNAPSHOT_DIR
},async t=>{
  const dir=path.resolve(process.env.ORQ_CONTEXT_SNAPSHOT_DIR);
  const issues=JSON.parse(await fs.readFile(path.join(dir,'issues.json'),'utf8'));
  const trace=[];
  const r=await runPilotPlanning({contextAdapters:{
    async readIssue({issueId}){trace.push('issue');return issues.find(x=>x.id===issueId);},
    async readDependencyStatus({issueId}){trace.push('dependency');return issues.find(x=>x.id===issueId);},
    async readSource({path:file}){trace.push(file);return fs.readFile(path.join(dir,file));}
  }});
  assert.equal(r.ok,true,r.code);
  assert.equal(r.plan.schema,'orqarq.plan.v1');
  assert.equal(r.cost.amount,0);
  assert.equal(r.usage.kind,'simulated-reported');
  assert.deepEqual(trace,['issue','dependency','index.html','api/linear.js','theme.css']);
  assert.equal(r.plan.changes.length,3);
  t.diagnostic('Real offline context -> deterministic fixture: '+JSON.stringify({usage:r.usage,cost:r.cost,outputBytes:Buffer.byteLength(JSON.stringify(r.plan),'utf8')}));
});
