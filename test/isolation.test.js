'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {authorizeRead,createReadGate,collectThroughGate}=require('../lib/orq-isolation/read-gate');
const {pilotRequest}=require('../lib/orq-context/pilot');
const {runIsolatedPilot,runIsolationProbe}=require('../lib/orq-isolation/sandbox');
const source={repository:pilotRequest.repository,revision:pilotRequest.revision,path:'index.html',maxBytes:256*1024};
test('capability is exact repository and pinned SHA, three paths only',()=>{
  for(const p of ['index.html','api/linear.js','theme.css'])assert.equal(authorizeRead('readSource',{...source,path:p}).path,p);
  for(const q of [{...source,repository:'other/repo'},{...source,revision:'HEAD'},{...source,revision:'a'.repeat(40)},{...source,path:'.env'},{...source,path:'../index.html'},{...source,path:'api/other.js'},{...source,maxBytes:999999},{...source,url:'https://example.invalid'}])assert.throws(()=>authorizeRead('readSource',q),{code:'SOURCE_SCOPE_DENIED'});
});
test('forged scope and other issue denied before backing calls',async()=>{
  const calls=[];
  const g=createReadGate({readIssue(q){calls.push(q);},readSource(q){calls.push(q);},readDependencyStatus(q){calls.push(q);}});
  await assert.rejects(g.readIssue({issueId:'EDE-12'}),{code:'ISSUE_SCOPE_DENIED'});
  await assert.rejects(g.readIssue({issueId:pilotRequest.issueId,comment:'fake'}),{code:'ISSUE_SCOPE_DENIED'});
  await assert.rejects(g.readDependencyStatus({issueId:'EDE-12'}),{code:'DEPENDENCY_SCOPE_DENIED'});
  await assert.rejects(g.readSource({...source,path:'.env'}),{code:'SOURCE_SCOPE_DENIED'});
  assert.deepEqual(calls,[]);
});
test('read-only gate cannot write or execute and denies unspecified capabilities',()=>{
  const g=createReadGate({readIssue(){},readSource(){}});
  assert.deepEqual(Object.keys(g).sort(),['readDependencyStatus','readIssue','readSource']);
  for(const op of ['git.write','git.branch','git.commit','git.pr','git.merge','git.permissions','linear.create','linear.comment','linear.transition','linear.settings','readSecret','supabase.read','vercel.deploy','production.sync','provider.call','provider.switch','executeCode','createCredential','configureWebhook','unknown'])
    assert.throws(()=>authorizeRead(op,{}),{code:'OPERATION_DENIED'});
});
test('only dependency status metadata of EDE-386 can leave read gate',async()=>{
  const g=createReadGate({readIssue(){},readSource(){},readDependencyStatus(){return {id:'EDE-386',statusType:'started',description:'private text',author:'private name'};}});
  assert.deepEqual(await g.readDependencyStatus({issueId:'EDE-386'}),{id:'EDE-386',statusType:'started'});
});
test('missing or altered frozen issue stops consumption before any source read',async()=>{
  let reads=0;
  await assert.rejects(collectThroughGate({readIssue(){return {id:pilotRequest.issueId,project:'OrqArq',updatedAt:'different'}},readSource(){reads++;}}),{code:'ISSUE_REVISION_MISMATCH'});
  assert.equal(reads,0);
});
test('actual confined subprocess: filesystem, OS socket, environment, process and operation denials',{skip:process.env.ORQ_ISOLATION_RUN!=='1'},()=>{
  const before=process.env.ORQ_PROBE_SECRET;
  try{
    process.env.ORQ_PROBE_SECRET='synthetic-parent-canary';
    const r=runIsolationProbe();
    assert.equal(Object.keys(r).length,24);
    for(const [probe,pass] of Object.entries(r))assert.equal(pass,true,probe);
  }finally{
    if(before===undefined)delete process.env.ORQ_PROBE_SECRET;else process.env.ORQ_PROBE_SECRET=before;
  }
});
test('actual confined planner receives only the authorized frozen context, zero spend',{
  skip:process.env.ORQ_ISOLATION_RUN!=='1'||!process.env.ORQ_CONTEXT_SNAPSHOT_DIR
},async t=>{
  const dir=path.resolve(process.env.ORQ_CONTEXT_SNAPSHOT_DIR);
  const issues=JSON.parse(fs.readFileSync(path.join(dir,'issues.json')));
  const trace=[];
  const r=await runIsolatedPilot({
    readIssue:async q=>{trace.push('issue:'+q.issueId);return issues.find(x=>x.id===q.issueId);},
    readDependencyStatus:async q=>{trace.push('status:'+q.issueId);return issues.find(x=>x.id===q.issueId);},
    readSource:async q=>{trace.push('file:'+q.path);return fs.readFileSync(path.join(dir,q.path));}
  });
  assert.equal(r.ok,true,r.code);assert.equal(r.mode,'simulation');assert.equal(r.cost.amount,0);
  assert.equal(r.plan.schema,'orqarq.plan.v1');assert.equal(r.plan.changes.length,3);
  assert.deepEqual(trace,['issue:EDE-387','status:EDE-386','file:index.html','file:api/linear.js','file:theme.css']);
  t.diagnostic('Approved frozen context -> isolated deterministic plan; cost zero, five approved reads only.');
});
