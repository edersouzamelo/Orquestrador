'use strict';

// Server-only draft. committedQuery(sql, values) must use a dedicated trusted
// database connection/pool, each statement independently autocommitted. A
// successful return is a committed result. No BEGIN/outer transaction, retry,
// HTTP RPC, connection string, env secret, or provider integration here.
function createPostgresLedger({committedQuery}={}){
  if(typeof committedQuery!=='function')throw Error('INVALID_LEDGER_DRIVER');
  async function call(sql,values){
    const result=await committedQuery(sql,values);
    if(!result||!Array.isArray(result.rows)||result.rows.length!==1||
      !Object.hasOwn(result.rows[0],'result'))throw Error('UNKNOWN_LEDGER_RESULT');
    return result.rows[0].result;
  }
  const args=b=>[b.operatorId,b.approvalId,b.requestId,b.bodySha256,b.provider,b.model,b.inputBound,b.outputBound];
  return Object.freeze({
    reserve:b=>call('select orq_billing_draft.reserve_prepared($1::uuid,$2::uuid,$3::uuid,$4::text,$5::text,$6::text,$7::integer,$8::integer) as result',args(b)),
    claim:b=>call('select orq_billing_draft.claim_prepared($1::uuid,$2::uuid,$3::uuid,$4::text,$5::text,$6::text,$7::integer,$8::integer) as result',args(b)),
    finish:(b,report)=>call('select orq_billing_draft.finish_simulated($1::uuid,$2::uuid,$3::uuid,$4::text,$5::bigint,$6::bigint,$7::boolean,$8::text,$9::text) as result',[b.operatorId,b.approvalId,b.requestId,b.bodySha256,report.inputTokens,report.outputTokens,report.verified,report.code,report.planSha256]),
    cancel:b=>call('select orq_billing_draft.cancel_reserved($1::uuid,$2::uuid) as result',[b.operatorId,b.requestId]),
    inspect:(operatorId,requestId)=>call('select orq_billing_draft.inspect_attempt($1::uuid,$2::uuid) as result',[operatorId,requestId]),
    recover:(operatorId,requestId)=>call('select orq_billing_draft.recover_abandoned($1::uuid,$2::uuid) as result',[operatorId,requestId])
  });
}
module.exports={createPostgresLedger};
