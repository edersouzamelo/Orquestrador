'use strict';

// Offline fixtures exercise the same unsigned payload and decoder as the
// future adapters. These are synthetic token counts, not a billing quote.
const {prepareRequest,decodeResponse}=require('./provider-contract');
const {officialSimulation}=require('../orq-planner/pilot');

function simulatedEnvelope(prepared,result){
  if(result.kind!=='success'||!result.usage)throw Error('INVALID_SIMULATION_FIXTURE');
  const {inputTokens:i,outputTokens:o}=result.usage;
  const {model,provider}=prepared;
  return provider==='openai'
    ? {model,service_tier:'default',status:'completed',usage:{input_tokens:i,output_tokens:o,input_tokens_details:{cached_tokens:0}},output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:result.outputText}]}]}
    : {model,role:'assistant',stop_reason:'end_turn',usage:{input_tokens:i,output_tokens:o,cache_creation_input_tokens:0,cache_read_input_tokens:0,service_tier:'standard',speed:'standard',inference_geo:'global'},content:[{type:'text',text:result.outputText}]};
}

function normalizeWireSimulation(prepared,status,envelope){
  const reply=decodeResponse(prepared,status,envelope);
  if(reply.ok)return {kind:'success',outputText:reply.outputText,
    usage:{inputTokens:reply.usage.inputTokens,outputTokens:reply.usage.outputTokens}};
  // Never release a reservation on an unverified wire response. Even a
  // provider error is not evidence of what was or was not charged.
  const kind=({
    INSUFFICIENT_BALANCE:'insufficient-balance',BILLING_BLOCKED:'insufficient-balance',
    RATE_LIMIT_OR_PROVIDER_CAP:'rate-limited',PROVIDER_SPEND_LIMIT:'rate-limited',
    INCOMPLETE_RESPONSE:'incomplete',PROVIDER_UNAVAILABLE:'unavailable'
  })[reply.code]??'billing-uncertain';
  return {kind,outputText:null,usage:null};
}

async function simulateWireProvider(request,{provider,model,signal}){
  const prepared=prepareRequest(provider,model,request);
  const result=await officialSimulation(request,{signal});
  return normalizeWireSimulation(prepared,200,simulatedEnvelope(prepared,result));
}

module.exports={simulateWireProvider,simulatedEnvelope,normalizeWireSimulation};
