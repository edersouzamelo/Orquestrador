'use strict';

// Candidate server-only paid transport. Not imported by any route or UI.
// A trusted server must supply a distinct real-paid ledger, explicit approval,
// and verified token bound for the exact body. Never use the simulation ledger.
// No default fetch, no implicit retries or fallback, no automatic settlement.
const {prepareRequest,decodeResponse,hash}=require('../../lib/orq-billing/provider-contract');
const {createSimulationClient,MAX_LIMITS}=require('../../lib/orq-planner/client');
const {anchor}=require('../../lib/orq-planner/pilot');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX=/^[a-f0-9]{64}$/;
const isId=x=>typeof x==='string'&&UUID.test(x);
const positive=x=>Number.isSafeInteger(x)&&x>0;
const fail=(code,financialState='not-dispatched')=>({ok:false,code,financialState});
const MAX_REPLY=65536;
async function readJson(response){
  if(!response?.body||typeof response.body.getReader!=='function')throw Error('INVALID_RESPONSE');
  const reader=response.body.getReader(),chunks=[];let bytes=0;
  try{
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>MAX_REPLY)throw Error('REPLY_LIMIT');
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }finally{
    // Do not wait for an uncooperative stream cancellation.
    Promise.resolve(reader.cancel()).catch(()=>{});
    reader.releaseLock();
  }
}
function createOpenAITransport({env={},fetchImpl,paidLedger}={}){
  const planner=createSimulationClient({anchor,simulate:()=>{throw Error('NOT_A_SIMULATION');}});
  const prepare=(context,model)=>prepareRequest('openai',model,planner.prepare(context));
  function describe(context,model){
    const wire=prepare(context,model);
    return Object.freeze({provider:'openai',model,bodySha256:wire.bodySha256,outputBound:wire.maxOutputTokens});
  }
  async function run(context,options={}){
    if(env.ORQ_OPENAI_ENABLED!=='yes')return fail('PAID_DISABLED');
    if(typeof fetchImpl!=='function'||!paidLedger||typeof paidLedger.claimPaid!=='function'||typeof paidLedger.recordProviderReceipt!=='function')return fail('PAID_LEDGER_REQUIRED');
    const key=env.OPENAI_API_KEY;
    if(typeof key!=='string'||!/^sk-[A-Za-z0-9_-]{8,512}$/.test(key))return fail('KEY_REQUIRED');
    const projectId=env.OPENAI_PROJECT_ID;
    if(typeof projectId!=='string'||!/^proj_[A-Za-z0-9_-]{3,180}$/.test(projectId))return fail('PROJECT_REQUIRED');
    const credentialSha256=hash(key);
    const {operatorId,approvalId,requestId,model,bodySha256,inputBound}=options??{};
    if(![operatorId,approvalId,requestId].every(isId)||typeof bodySha256!=='string'||!HEX.test(bodySha256)||!positive(inputBound)||inputBound>MAX_LIMITS.inputTokens)return fail('INVALID_BINDING');
    let wire;
    try{wire=prepare(context,model);}catch{return fail('INVALID_CONTEXT_OR_ROUTE');}
    if(wire.bodySha256!==bodySha256)return fail('BODY_MISMATCH');
    const binding=Object.freeze({operatorId,approvalId,requestId,provider:'openai',model,bodySha256,inputBound,outputBound:wire.maxOutputTokens,projectId,credentialSha256});
    let lease;
    try{lease=await paidLedger.claimPaid(binding);}catch{return fail('CLAIM_UNCERTAIN','held-for-reconciliation');}
    if(!lease||lease.status!=='CLAIMED_PAID')return fail('APPROVAL_OR_RESERVATION_REQUIRED');
    if(Object.keys(binding).some(k=>lease[k]!==binding[k])||!positive(lease.reservedMicros)||!positive(lease.expiresAtMs)||lease.expiresAtMs<=Date.now())return fail('INVALID_PAID_CLAIM','held-for-reconciliation');
    let result,providerRequestId=null,providerResponseId=null;
    try{
      const response=await fetchImpl(wire.endpoint,{method:'POST',headers:{...wire.headers,authorization:'Bearer '+key,'OpenAI-Project':projectId},
        body:wire.body,redirect:'error',signal:AbortSignal.timeout(15000)});
      const requestHeader=response.headers?.get('x-request-id');
      if(typeof requestHeader==='string'&&/^req_[A-Za-z0-9_-]{1,180}$/.test(requestHeader))providerRequestId=requestHeader;
      const reply=await readJson(response);
      if(typeof reply?.id==='string'&&/^resp_[A-Za-z0-9_-]{1,180}$/.test(reply.id))providerResponseId=reply.id;
      result=decodeResponse(wire,response.status,reply);
      if(result.usage&&result.usage.inputTokens>inputBound)result={...result,ok:false,code:'INPUT_BOUND_EXCEEDED',outputText:null};
    }catch{result={ok:false,code:'PROVIDER_RESPONSE_UNCERTAIN',usage:null,outputText:null};}
    const receipt=Object.freeze({code:result.code,usage:result.usage?Object.freeze({...result.usage}):null,providerRequestId,providerResponseId,
      chargeCertain:false,financialState:'held-for-reconciliation'});
    try{
      if(await paidLedger.recordProviderReceipt(binding,receipt)!=='HELD')return fail('RECEIPT_UNCERTAIN','held-for-reconciliation');
    }catch{return fail('RECEIPT_UNCERTAIN','held-for-reconciliation');}
    // This is a candidate only. Semantic validation and human review are
    // mandatory downstream. All paid attempts stay held until reconciled.
    return {...receipt,ok:result.ok,candidateText:result.ok?result.outputText:null};
  }
  return Object.freeze({describe,run});
}
module.exports={createOpenAITransport};
