'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPaidPostgresLedger}=require('../lib/orq-billing/paid-postgres');
const {createCommittedQuery,createPaidCommittedQuery}=require('../lib/orq-billing/private-postgres');
const b={operatorId:'00000000-0000-0000-0000-000000000001',approvalId:'00000000-0000-0000-0000-000000000002',requestId:'00000000-0000-0000-0000-000000000003',provider:'openai',model:'gpt-6-luna',bodySha256:'a'.repeat(64),inputBound:100,outputBound:1600,projectId:'proj_fixture',credentialSha256:'b'.repeat(64)};
const receipt={code:'WIRE_RESPONSE_PARSED',usage:{inputTokens:100,outputTokens:50,cachedInputTokens:0,tariffCompatible:true},providerRequestId:'req_fixture',providerResponseId:'resp_fixture'};
test('real-paid commit adapter has only claim and receipt, exact parameter binding',async()=>{
 const calls=[];const pool={async connect(){return {query:async(sql,values)=>{calls.push([sql,values]);return sql==='COMMIT'?{command:'COMMIT'}:{rows:[{result:sql.includes('claim_paid')?{status:'CLAIMED_PAID',...b}:'HELD'}]};},release(){}};}};
 const ledger=createPaidPostgresLedger({pool});
 assert.equal((await ledger.claimPaid(b)).status,'CLAIMED_PAID');assert.equal(await ledger.recordProviderReceipt(b,receipt),'HELD');
 assert.deepEqual(Object.keys(ledger),['claimPaid','recordProviderReceipt']);
 const queries=calls.filter(x=>x[0].startsWith('select'));
 assert.deepEqual(queries[0][1],[b.operatorId,b.approvalId,b.requestId,b.bodySha256,b.provider,b.model,b.inputBound,b.outputBound,b.projectId,b.credentialSha256]);
 assert.deepEqual(queries[1][1].slice(10),['WIRE_RESPONSE_PARSED',100,50,0,true,'req_fixture','resp_fixture']);
 assert.equal(calls.filter(x=>x[0]==='COMMIT').length,2);
});
test('simulation and paid SQL allowlists are mutually exclusive',async()=>{
 const pool={connect(){throw Error('must not connect');}};
 await assert.rejects(()=>createCommittedQuery({pool})('select orq_billing_api.claim_paid($1::uuid) as result',['x']),/INVALID_PRIVATE_STATEMENT/);
 await assert.rejects(()=>createPaidCommittedQuery({pool})('select orq_billing_api.finish_simulated($1::uuid) as result',['x']),/INVALID_PRIVATE_STATEMENT/);
});
