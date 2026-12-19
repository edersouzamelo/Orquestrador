'use strict';
const {createPaidCommittedQuery}=require('./private-postgres');
const args=b=>[b.operatorId,b.approvalId,b.requestId,b.bodySha256,b.provider,b.model,b.inputBound,b.outputBound,b.projectId,b.credentialSha256];
const types='$1::uuid,$2::uuid,$3::uuid,$4::text,$5::text,$6::text,$7::integer,$8::integer,$9::text,$10::text';
function createPaidPostgresLedger({pool}={}){
 const query=createPaidCommittedQuery({pool});
 async function call(sql,values){
  const out=await query(sql,values);
  if(!Array.isArray(out?.rows)||out.rows.length!==1||!Object.hasOwn(out.rows[0],'result'))throw Error('PAID_RESULT_UNCERTAIN');
  return out.rows[0].result;
 }
 return Object.freeze({
  claimPaid:b=>call('select orq_billing_api.claim_paid('+types+') as result',args(b)),
  recordProviderReceipt:(b,r)=>call('select orq_billing_api.record_paid_receipt('+types+',$11::text,$12::bigint,$13::bigint,$14::bigint,$15::boolean,$16::text,$17::text) as result',
   [...args(b),r.code,r.usage?.inputTokens??null,r.usage?.outputTokens??null,r.usage?.cachedInputTokens??null,r.usage?.tariffCompatible??null,r.providerRequestId,r.providerResponseId])
 });
}
module.exports={createPaidPostgresLedger};
