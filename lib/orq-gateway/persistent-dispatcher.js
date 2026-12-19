'use strict';

// This is the persistent execution lane for an already selected route.
// The trusted caller must obtain an explicit approval for the exact prepared
// request. It cannot switch routes; the ledger verifies selection + consent.
// Only the built-in offline fixture can execute. No paid transport exists.
const {createSimulationClient,MAX_LIMITS}=require('../orq-planner/client');
const {anchor}=require('../orq-planner/pilot');
const {prepareRequest,hash}=require('../orq-billing/provider-contract');
const {simulateWireProvider}=require('../orq-billing/wire-simulation');

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId=x=>typeof x==='string'&&UUID.test(x);
const cost=()=>({currency:'USD',amount:0,kind:'simulated-zero'});
const fail=(code,extra={})=>({ok:false,code,mode:'persistent-simulation',plan:null,cost:cost(),...extra});
const safeCodes=new Set(['NO_OPERATOR','DISABLED_OR_PAUSED','APPROVAL_REQUIRED','PREPARED_REQUEST_MISMATCH','DUPLICATE','RECONCILIATION_REQUIRED','BALANCE_UNKNOWN','PRICE_UNKNOWN','APPROVAL_CAP','INSUFFICIENT_BALANCE','BUDGET_EXCEEDED','NO_CLAIM','STALE_RESERVATION','DISPATCH_OR_RECONCILIATION_PENDING']);
const safeResult=x=>safeCodes.has(x)?x:'LEDGER_UNCERTAIN';
const knownUsage=r=>r.usage&&Number.isSafeInteger(r.usage.inputTokens)&&r.usage.inputTokens>=0&&r.usage.inputTokens<=MAX_LIMITS.inputTokens&&Number.isSafeInteger(r.usage.outputTokens)&&r.usage.outputTokens>=0&&r.usage.outputTokens<=MAX_LIMITS.outputTokens;

function createPersistentSimulationDispatcher({ledger}={}){
  if(!ledger||['reserve','claim','finish','cancel','inspect','recover'].some(k=>typeof ledger[k]!=='function'))throw Error('INVALID_LEDGER');
  function preflight(context,provider,model){
    const snapshot=structuredClone(context);
    const client=createSimulationClient({anchor,simulate:(request,options)=>simulateWireProvider(request,{...options,provider,model})});
    const request=client.prepare(snapshot);
    const wire=prepareRequest(provider,model,request);
    // Synthetic bounded cap for the offline fixture ONLY; never a real
    // provider token count. The draft must not use this for paid execution.
    const descriptor=Object.freeze({provider,model,bodySha256:wire.bodySha256,inputBound:MAX_LIMITS.inputTokens,outputBound:wire.maxOutputTokens});
    return {snapshot,descriptor};
  }
  function describe(context,{provider,model}={}){
    // Only identifiers/bounds/digest escape, never raw body or source.
    return preflight(context,provider,model).descriptor;
  }
  async function run(context,options={}){
    if(!options||Object.keys(options).some(k=>!['operatorId','approvalId','requestId','provider','model','signal'].includes(k)))return fail('INVALID_REQUEST');
    const {operatorId,approvalId,requestId,provider,model,signal}=options;
    if(![operatorId,approvalId,requestId].every(validId)||(signal!==undefined&&!(signal instanceof AbortSignal)))return fail('INVALID_REQUEST');
    if(signal?.aborted)return fail('CANCELLED');
    let snapshot,descriptor;
    try{({snapshot,descriptor}=preflight(context,provider,model));}catch{return fail('INVALID_CONTEXT_OR_ROUTE');}
    const binding=Object.freeze({operatorId,approvalId,requestId,...descriptor});
    try{
      const reserved=await ledger.reserve(binding);
      if(reserved!=='RESERVED')return fail(safeResult(reserved),{requestId});
      if(signal?.aborted){
        const cancelled=await ledger.cancel(binding);
        return fail(cancelled==='CANCELLED'?'CANCELLED':'LEDGER_UNCERTAIN',{requestId});
      }
      // Distinct durable commits. If either response is lost, never retry.
      const claimed=await ledger.claim(binding);
      if(claimed!=='CLAIMED')return fail(safeResult(claimed),{requestId,reservationPending:true});

      const client=createSimulationClient({anchor,simulate:(request,opts)=>{
        const wire=prepareRequest(provider,model,request);
        if(wire.bodySha256!==binding.bodySha256)throw Error('BODY_MISMATCH');
        return simulateWireProvider(request,{...opts,provider,model});
      }});
      let result;
      try{result=await client.plan(snapshot,{signal});}
      catch{result={ok:false,code:'PROVIDER_UNAVAILABLE',usage:null,plan:null};}
      const verified=Boolean(knownUsage(result)&&!['TOKEN_LIMIT_EXCEEDED','INVALID_USAGE','BILLING_UNCERTAIN'].includes(result.code));
      const report=Object.freeze({inputTokens:verified?result.usage.inputTokens:null,outputTokens:verified?result.usage.outputTokens:null,verified,code:result.code,planSha256:result.ok?hash(JSON.stringify(result.plan)):null});
      const finished=await ledger.finish(binding,report);
      if(finished!=='SETTLED')return fail(finished==='HELD'?'RECONCILIATION_REQUIRED':'LEDGER_UNCERTAIN',{requestId});
      return {...result,mode:'persistent-simulation',provider,model,requestId,cost:cost(),financialState:'settled'};
    }catch{
      // Errors may mean commit succeeded but acknowledgement was lost.
      // Do not retry, reselect, expose diagnostics, release or return a plan.
      return fail('LEDGER_UNCERTAIN',{requestId});
    }
  }
  async function inspect(operatorId,requestId){
    if(!validId(operatorId)||!validId(requestId))return fail('INVALID_REQUEST');
    try{return {ok:true,mode:'persistent-simulation',attempt:await ledger.inspect(operatorId,requestId),cost:cost()};}
    catch{return fail('LEDGER_UNCERTAIN');}
  }
  async function recover(operatorId,requestId){
    if(!validId(operatorId)||!validId(requestId))return fail('INVALID_REQUEST');
    try{
      const code=await ledger.recover(operatorId,requestId);
      return {ok:['CANCELLED_EXPIRED','HELD_ABANDONED','ALREADY_TERMINAL'].includes(code),code,mode:'persistent-simulation',cost:cost()};
    }catch{return fail('LEDGER_UNCERTAIN');}
  }
  return Object.freeze({describe,run,inspect,recover});
}
module.exports={createPersistentSimulationDispatcher};
