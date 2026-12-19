'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPersistentSimulationDispatcher}=require('../lib/orq-gateway/persistent-dispatcher');
const {createPostgresLedger}=require('../lib/orq-billing/postgres-ledger');
const {demoContext}=require('../dev/gateway-preview/fixture');
const {hash}=require('../lib/orq-billing/provider-contract');
const {randomUUID}=require('node:crypto');
const options=(provider='anthropic')=>({operatorId:randomUUID(),approvalId:randomUUID(),requestId:randomUUID(),provider,model:provider==='anthropic'?'claude-haiku-5-5':'gpt-6-luna'});
const method=sql=>sql.match(/orq_billing_draft\.([a-z_]+)\(/)?.[1];
function harness(responses=[]){
  const calls=[];
  const committedQuery=async(sql,values)=>{
    calls.push({method:method(sql),sql,values});
    assert.ok(!sql.includes('BEGIN')&&!sql.includes('COMMIT'));
    assert.equal((sql.match(/\$\d+/g)||[]).length,values.length);
    const item=responses.shift();
    if(item instanceof Error)throw item;
    return item===undefined?{rows:[]}:{rows:[{result:item}]};
  };
  return {calls,dispatcher:()=>createPersistentSimulationDispatcher({ledger:createPostgresLedger({committedQuery})})};
}
test('each provider uses exactly one committed reserve/claim/finish in order with identical binding',async()=>{
  for(const provider of ['openai','anthropic']){
    const {calls,dispatcher}=harness(['RESERVED','CLAIMED','SETTLED']);
    const d=dispatcher(),ctx=demoContext(),o=options(provider),desc=d.describe(ctx,o);
    assert.equal(Object.keys(desc).length,5);assert.equal(desc.inputBound,8000);assert.equal(desc.outputBound,1600);
    const r=await d.run(ctx,o);
    assert.equal(r.ok,true,r.code);assert.equal(r.cost.amount,0);assert.equal(r.financialState,'settled');
    assert.deepEqual(calls.map(c=>c.method),['reserve_prepared','claim_prepared','finish_simulated']);
    const b=[o.operatorId,o.approvalId,o.requestId,desc.bodySha256,o.provider,o.model,8000,1600];
    assert.deepEqual(calls[0].values,b);assert.deepEqual(calls[1].values,b);
    assert.deepEqual(calls[2].values.slice(0,4),b.slice(0,4));
    assert.equal(calls[2].values[6],true);assert.equal(calls[2].values[7],'OK');
    assert.equal(calls[2].values[8],hash(JSON.stringify(r.plan)));
    assert.ok(!JSON.stringify(calls).includes('synthetic source'));
  }
});
test('wrong selection or invalid context cannot reserve or run',async()=>{
  const {calls,dispatcher}=harness([]),d=dispatcher(),o=options(),ctx=demoContext();
  assert.equal((await d.run(ctx,{...o,model:'gpt-6-luna'})).code,'INVALID_CONTEXT_OR_ROUTE');
  assert.equal((await d.run({...ctx,serialized:'{}'},o)).code,'INVALID_CONTEXT_OR_ROUTE');
  assert.equal(calls.length,0);
});
test('expired or missing approval, budget and duplicate stop BEFORE claim or finish',async()=>{
  for(const code of ['APPROVAL_REQUIRED','PREPARED_REQUEST_MISMATCH','BUDGET_EXCEEDED','INSUFFICIENT_BALANCE','DUPLICATE','DISABLED_OR_PAUSED']){
    const {calls,dispatcher}=harness([code]);
    const r=await dispatcher().run(demoContext(),options());
    assert.equal(r.code,code);assert.equal(r.plan,null);
    assert.deepEqual(calls.map(c=>c.method),['reserve_prepared']);
  }
});
test('claim denied after reserve cannot execute or erase reservation',async()=>{
  const {calls,dispatcher}=harness(['RESERVED','STALE_RESERVATION']);
  const r=await dispatcher().run(demoContext(),options());
  assert.equal(r.code,'STALE_RESERVATION');assert.equal(r.reservationPending,true);
  assert.equal(r.plan,null);assert.deepEqual(calls.map(c=>c.method),['reserve_prepared','claim_prepared']);
});
test('loss of acknowledgement at each persistence boundary never triggers retry or returns plan',async()=>{
  for(const prefix of [[],['RESERVED'],['RESERVED','CLAIMED']]){
    const {calls,dispatcher}=harness([...prefix,new Error('private database details')]);
    const r=await dispatcher().run(demoContext(),options());assert.equal(r.code,'LEDGER_UNCERTAIN');assert.equal(r.plan,null);
    assert.equal(calls.length,prefix.length+1);assert.ok(!JSON.stringify(r).includes('private database details'));
  }
});
test('unconfirmed settlement (including a held charge) never yields a plan',async()=>{
  for(const result of ['HELD','NO_SETTLEMENT',null]){
    const {calls,dispatcher}=harness(['RESERVED','CLAIMED',result]);const r=await dispatcher().run(demoContext(),options());
    assert.equal(r.plan,null);assert.equal(r.code,result==='HELD'?'RECONCILIATION_REQUIRED':'LEDGER_UNCERTAIN');assert.equal(calls.length,3);
  }
});
test('new dispatcher instance consults database, not an in-memory attempted set',async()=>{
  const status={state:'settled',history:[{state:'reserved'},{state:'dispatched'},{state:'settled'}]};
  const {calls,dispatcher}=harness(['RESERVED','CLAIMED','SETTLED',status,'DUPLICATE','ALREADY_TERMINAL']);
  const o=options();assert.equal((await dispatcher().run(demoContext(),o)).ok,true);
  const restarted=dispatcher();assert.deepEqual((await restarted.inspect(o.operatorId,o.requestId)).attempt,status);
  assert.equal((await restarted.run(demoContext(),o)).code,'DUPLICATE');
  assert.equal((await restarted.recover(o.operatorId,o.requestId)).code,'ALREADY_TERMINAL');
  assert.deepEqual(calls.map(c=>c.method),['reserve_prepared','claim_prepared','finish_simulated','inspect_attempt','reserve_prepared','recover_abandoned']);
});
test('restart path has no dispatch for held or orphaned requests',async()=>{
  const {calls,dispatcher}=harness(['HELD_ABANDONED',{state:'held'},'DISABLED_OR_PAUSED']);
  const o=options(),d=dispatcher();assert.equal((await d.recover(o.operatorId,o.requestId)).code,'HELD_ABANDONED');
  assert.equal((await d.inspect(o.operatorId,o.requestId)).attempt.state,'held');
  assert.equal((await d.run(demoContext(),o)).code,'DISABLED_OR_PAUSED');
  assert.deepEqual(calls.map(c=>c.method),['recover_abandoned','inspect_attempt','reserve_prepared']);
});
test('cancellation after committed reserve but before claim uses only pre-dispatch cancel',async()=>{
  const ctl=new AbortController(),calls=[];
  const d=createPersistentSimulationDispatcher({ledger:createPostgresLedger({committedQuery:async(sql,values)=>{
    calls.push(method(sql));if(calls.length===1)ctl.abort();
    return {rows:[{result:calls.length===1?'RESERVED':'CANCELLED'}]};
  }})});
  assert.equal((await d.run(demoContext(),{...options(),signal:ctl.signal})).code,'CANCELLED');
  assert.deepEqual(calls,['reserve_prepared','cancel_reserved']);
});
test('cancellation after durable claim preserves uncertain charge, never releases',async()=>{
  const ctl=new AbortController(),calls=[];
  const d=createPersistentSimulationDispatcher({ledger:createPostgresLedger({committedQuery:async(sql,values)=>{
    calls.push(method(sql));if(calls.length===2)ctl.abort();
    if(calls.length===3)assert.deepEqual(values.slice(4),[null,null,false,'CANCELLED',null]);
    return {rows:[{result:['RESERVED','CLAIMED','HELD'][calls.length-1]}]};
  }})});
  assert.equal((await d.run(demoContext(),{...options(),signal:ctl.signal})).code,'RECONCILIATION_REQUIRED');
  assert.deepEqual(calls,['reserve_prepared','claim_prepared','finish_simulated']);
});
test('caller mutated context during reservation cannot change already hashed body',async()=>{
  const ctx=demoContext(),o=options(),calls=[];
  const d=createPersistentSimulationDispatcher({ledger:createPostgresLedger({committedQuery:async(sql,values)=>{
    calls.push({method:method(sql),values});if(calls.length===1){ctx.context.issue.acceptanceCriteria=['mutated'];ctx.serialized=JSON.stringify(ctx.context);}
    return {rows:[{result:['RESERVED','CLAIMED','SETTLED'][calls.length-1]}]};
  }})});
  assert.equal((await d.run(ctx,o)).ok,true);assert.equal(calls[0].values[3],calls[1].values[3]);assert.equal(calls[0].values[3],calls[2].values[3]);
});
test('worker process dies just after each fixture commit; a new process cannot dispatch the duplicate',()=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
  const {DatabaseSync}=require('node:sqlite');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'orq-fixture-restart-'));
  try{
    const script=path.join(__dirname,'fixtures','persistent-dispatcher-crash.cjs');
    for(const [operation,expected] of [['reserve_prepared','reserved'],['claim_prepared','dispatched'],['finish_simulated','settled']]){
      const dbfile=path.join(dir,operation+'.sqlite');
      const child=(...args)=>spawnSync(process.execPath,['--no-warnings',script,dbfile,...args],{encoding:'utf8',timeout:5000});
      assert.equal(child('run',operation).status,73);
      const inspection=child('inspect');assert.equal(inspection.status,0,inspection.stderr);
      assert.equal(JSON.parse(inspection.stdout).attempt.state,expected);
      const retry=child('run');assert.equal(retry.status,0,retry.stderr);assert.equal(JSON.parse(retry.stdout).code,'DUPLICATE');
      const db=new DatabaseSync(dbfile,{readOnly:true});
      const calls=db.prepare('select method from calls order by id').all().map(x=>x.method);db.close();
      const prefix=['reserve_prepared','claim_prepared','finish_simulated'];
      assert.deepEqual(calls,[...prefix.slice(0,prefix.indexOf(operation)+1),'inspect_attempt','reserve_prepared']);
    }
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
