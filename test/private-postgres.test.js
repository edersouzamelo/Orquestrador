'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCommittedQuery,createPrivatePostgresLedger}=require('../lib/orq-billing/private-postgres');
const {randomUUID}=require('node:crypto');
function fixture(){
 const binding={operatorId:randomUUID(),approvalId:randomUUID(),requestId:randomUUID(),bodySha256:'a'.repeat(64),provider:'openai',model:'gpt-6-luna',inputBound:8000,outputBound:1600};
 const calls=[],releases=[];
 const pool={async connect(){calls.push(['connect']);return {query:async(...args)=>{calls.push(args);return args[0]==='COMMIT'?{command:'COMMIT'}:{rows:[{result:'RESERVED'}]};},release:x=>releases.push(x)};}};
 return {binding,calls,releases,pool};
}
test('dedicated pool commits private scoped query and releases only after confirmation',async()=>{
 const {binding,calls,releases,pool}=fixture();
 const result=await createPrivatePostgresLedger({pool}).reserve(binding);
 assert.equal(result,'RESERVED');
 assert.deepEqual(calls.map(x=>x[0]),['connect','BEGIN',"SET LOCAL statement_timeout = '10s'","SET LOCAL lock_timeout = '5s'",'select orq_billing_api.reserve_prepared($1::uuid,$2::uuid,$3::uuid,$4::text,$5::text,$6::text,$7::integer,$8::integer) as result','COMMIT']);
 assert.equal(calls[4][1][0],binding.operatorId);assert.equal(calls[4][1][3],binding.bodySha256);
 assert.deepEqual(releases,[false]);
});
test('driver rejects arbitrary SQL, extra SQL and direct draft access before acquiring connection',async()=>{
 const {pool,calls}=fixture(),query=createCommittedQuery({pool});
 for(const s of ['select 1','select orq_billing_draft.inspect_attempt($1::uuid,$2::uuid) as result','select orq_billing_api.inspect_attempt($1::uuid,$2::uuid) as result; select 1','select orq_billing_api.reconcile($1::uuid,$2::uuid) as result']){
  await assert.rejects(()=>query(s,['x','y']),/INVALID_PRIVATE_STATEMENT/);
 }
 assert.equal(calls.length,0);
});
test('uncertain commit destroys connection, does not retry and hides private diagnostics',async()=>{
 let commits=0;const calls=[],releases=[];
 const pool={async connect(){calls.push('connect');return {query:async sql=>{calls.push(sql);if(sql==='COMMIT'){commits++;throw Error('private diagnostics');}return {rows:[{result:'RESERVED'}]};},release:x=>releases.push(x)};}};
 const {binding}=fixture();
 await assert.rejects(()=>createPrivatePostgresLedger({pool}).reserve(binding),/^Error: LEDGER_COMMIT_UNCERTAIN$/);
 assert.equal(commits,1);assert.deepEqual(releases,[true]);assert.equal(calls.filter(x=>x==='connect').length,1);
});
test('non-COMMIT acknowledgement never returns success',async()=>{
 const releases=[];const pool={async connect(){return {query:async sql=>sql==='COMMIT'?{command:'ROLLBACK'}:{rows:[{result:'RESERVED'}]},release:x=>releases.push(x)};}};
 await assert.rejects(()=>createPrivatePostgresLedger({pool}).reserve(fixture().binding),/LEDGER_COMMIT_UNCERTAIN/);
 assert.deepEqual(releases,[true]);
});
