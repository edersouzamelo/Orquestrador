'use strict';

const {randomUUID}=require('node:crypto');
const {createSimulationClient,MAX_LIMITS}=require('../orq-planner/client');
const {anchor}=require('../orq-planner/pilot');
const {simulateWireProvider}=require('../orq-billing/wire-simulation');

// Synthetic tariffs for exercising integer arithmetic. Not billing data,
// model availability, a live API, or approval to spend real credits.
const CATALOG=Object.freeze([
  Object.freeze({provider:'anthropic',model:'claude-haiku-5-5',inputRate:100000,outputRate:500000}),
  Object.freeze({provider:'anthropic',model:'claude-sonnet-5-5',inputRate:2000000,outputRate:10000000}),
  Object.freeze({provider:'openai',model:'gpt-6-luna',inputRate:100000,outputRate:500000}),
  Object.freeze({provider:'openai',model:'gpt-6.2-sol',inputRate:2000000,outputRate:10000000})
]);
const PROVIDERS=['anthropic','openai'];
const MAX_MICROS=1_000_000_000; // sandbox cap, USD 1000 in synthetic units
const DAY=86400000;
const MAX_ATTEMPTS=1000;
const cost=(m,input,output)=>Number((BigInt(m.inputRate)*BigInt(input)+
  BigInt(m.outputRate)*BigInt(output)+999999n)/1000000n);
const maxCost=m=>cost(m,MAX_LIMITS.inputTokens,MAX_LIMITS.outputTokens);
const integer=(n,max=MAX_MICROS)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const keys=(o,ks)=>o && typeof o==='object' && !Array.isArray(o) &&
  Object.keys(o).length===ks.length && ks.every(k=>own(o,k));
const copy=o=>structuredClone(o);
const zero=()=>({currency:'USD',amount:0,kind:'simulated-zero'});
const response=(code,extra={})=>({ok:false,code,mode:'simulation',cost:zero(),...extra});
const same=(a,b)=>Boolean(a&&b&&a.model===b.model&&a.provider===b.provider);

/**
 * Trusted server-side, in-memory simulation. No network, secret, HTTP
 * route, production persistence or real billing. Test transports are
 * injected only by the maintainer. Approval is a simulation of a human
 * decision, not authenticated authorization or a payment permission.
 */
function createSimulationGateway({wallets,budgetMicros,clock=Date.now,
  maxAgeMs=DAY,approvalTtlMs=5*60*1000,transports={},limits}={}) {
  if(!keys(wallets,PROVIDERS)||!integer(budgetMicros)||!integer(maxAgeMs,7*DAY)||!maxAgeMs||
    !integer(approvalTtlMs,DAY)||!approvalTtlMs||typeof clock!=='function'||
    !transports||typeof transports!=='object'||Array.isArray(transports)||
    Object.keys(transports).some(p=>!PROVIDERS.includes(p)||typeof transports[p]!=='function'))
    throw Error('INVALID_GATEWAY_CONFIGURATION');
  function now() {
    const n=clock();
    if(!integer(n,Number.MAX_SAFE_INTEGER)) throw Error('INVALID_CLOCK');
    return n;
  }
  function walletSnapshot(s,t) {
    if(!keys(s,['balanceMicros','observedAt','expiresAt'])||!integer(s.balanceMicros)||
      !integer(s.observedAt,Number.MAX_SAFE_INTEGER)||s.observedAt>t||
      !(s.expiresAt===null||integer(s.expiresAt,Number.MAX_SAFE_INTEGER)))
      throw Error('INVALID_WALLET');
    return {...s,spentMicros:0,heldMicros:0,blocked:false,lastSettlement:s.observedAt};
  }
  const initial=now();
  const ledger=Object.fromEntries(PROVIDERS.map(p=>[p,walletSnapshot(wallets[p],initial)]));
  let budgetSpent=0,budgetHeld=0,active=null,policy=null,pending=null,paused=false,
    inFlight=false,uncertain=false,lastTime=initial;
  const attempted=new Set(),audit=[];
  const clients=Object.fromEntries(CATALOG.map(m=>[m.model,createSimulationClient({
    anchor,limits,simulate:(request,options)=>(transports[m.provider]??simulateWireProvider)(request,
      {...options,provider:m.provider,model:m.model})
  })]));
  function time() {
    const t=now();
    if(t<lastTime) throw Error('CLOCK_REGRESSION');
    lastTime=t;return t;
  }
  function log(event,t,data={}) {audit.push({event,at:t,...data});}
  function walletView(p,t) {
    const w=ledger[p];
    const available=Math.max(0,w.balanceMicros-w.spentMicros-w.heldMicros);
    const state=w.blocked?'blocked':w.expiresAt===null?'unknown-expiration':
      t>=w.expiresAt?'expired':t-w.observedAt>maxAgeMs?'stale':'estimated';
    return {...w,availableMicros:available,state};
  }
  function eligible(m,t) {
    const w=walletView(m.provider,t);
    return w.state==='estimated'&&w.availableMicros>=maxCost(m)&&
      budgetMicros-budgetSpent-budgetHeld>=maxCost(m);
  }
  function evaluate(choice,t) {
    if(choice.mode==='manual') return CATALOG.find(m=>m.model===choice.model&&eligible(m,t))??null;
    // Within a provider retain the approved compatible model if affordable;
    // otherwise use the first eligible candidate from the fixed catalog.
    const options=PROVIDERS.map(p=>{
      const candidates=CATALOG.filter(m=>m.provider===p&&eligible(m,t));
      return candidates.find(m=>same(m,active))??candidates[0];
    }).filter(Boolean);
    options.sort((a,b)=>walletView(b.provider,t).availableMicros-walletView(a.provider,t).availableMicros||
      Number(same(b,active))-Number(same(a,active))||a.provider.localeCompare(b.provider));
    return options[0]??null;
  }
  function view() {
    const t=time();
    return copy({mode:'simulation',active,policy,pending,paused,inFlight,uncertain,
      wallets:Object.fromEntries(PROVIDERS.map(p=>[p,walletView(p,t)])),
      budget:{limitMicros:budgetMicros,spentMicros:budgetSpent,heldMicros:budgetHeld},
      models:CATALOG.map(m=>({...m,maxCostMicros:maxCost(m)})),audit,cost:zero()});
  }
  function validChoice(c) {
    return keys(c,['mode'])&&c.mode==='auto' ||
      keys(c,['mode','model'])&&c.mode==='manual'&&CATALOG.some(m=>m.model===c.model);
  }
  function propose(choice,t,reason) {
    const target=evaluate(choice,t);
    if(!target) {
      pending=null;paused=true;
      log('no-eligible-model',t,{reason});
      return response('NO_ELIGIBLE_MODEL',{suggestion:choice.mode==='manual'?
        copy(evaluate({mode:'auto'},t)):null});
    }
    if(same(target,active)) {
      policy=copy(choice);pending=null;paused=false;
      log('selection-unchanged',t,{model:target.model,policy:copy(choice)});
      return {ok:true,code:'READY',mode:'simulation',selection:copy(active),cost:zero()};
    }
    pending={id:randomUUID(),issuedAt:t,expiresAt:t+approvalTtlMs,
      from:active?copy(active):null,to:{provider:target.provider,model:target.model},
      choice:copy(choice),reason,maxCostMicros:maxCost(target),
      availableMicros:walletView(target.provider,t).availableMicros};
    paused=true;
    log('approval-requested',t,{id:pending.id,from:pending.from,to:pending.to,reason});
    return response('AWAITING_APPROVAL',{proposal:copy(pending)});
  }
  function requestSelection(choice) {
    const t=time();
    if(!validChoice(choice)) return response('INVALID_SELECTION');
    if(inFlight) return response('BUSY');
    if(uncertain) return response('RECONCILIATION_REQUIRED');
    return propose(choice,t,active?'selection-change':'initial-selection');
  }
  function decide(id,decision,actor) {
    const t=time();
    if(inFlight) return response('BUSY');
    if(uncertain) return response('RECONCILIATION_REQUIRED');
    if(!pending||id!==pending.id||!['approve','deny'].includes(decision)||
      typeof actor!=='string'||!actor.trim()||actor.length>80) return response('INVALID_APPROVAL');
    const proposal=pending;pending=null;paused=true;
    if(t>=proposal.expiresAt) {
      log('approval-expired',t,{id});return response('APPROVAL_EXPIRED');
    }
    if(decision==='deny') {
      log('approval-denied',t,{id,actor});return response('PAUSED');
    }
    const target=evaluate(proposal.choice,t);
    if(!same(target,proposal.to)) {
      log('approval-stale',t,{id});return response('PROPOSAL_STALE');
    }
    active=copy(proposal.to);policy=copy(proposal.choice);paused=false;
    log('approval-granted',t,{id,actor,from:proposal.from,to:copy(active)});
    return {ok:true,code:'READY',mode:'simulation',selection:copy(active),cost:zero()};
  }
  function refreshWallet(p,s) {
    const t=time();
    if(!PROVIDERS.includes(p)) return response('INVALID_WALLET');
    if(inFlight) return response('BUSY');
    if(uncertain) return response('RECONCILIATION_REQUIRED');
    let next;
    try{next=walletSnapshot(s,t);}catch{return response('INVALID_WALLET');}
    if(next.observedAt<=ledger[p].observedAt||next.observedAt<ledger[p].lastSettlement)
      return response('STALE_SNAPSHOT');
    ledger[p]=next;
    log('wallet-refreshed',t,{provider:p,observedAt:next.observedAt});
    return {ok:true,code:'REFRESHED',mode:'simulation',cost:zero()};
  }
  async function run(contextResult,options={}) {
    const t=time();
    if(!options||typeof options!=='object'||Array.isArray(options)||
      Object.keys(options).some(k=>!['requestId','signal'].includes(k))) return response('INVALID_REQUEST');
    const {requestId,signal}=options;
    if(typeof requestId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(requestId)||
      (signal!==undefined&&!(signal instanceof AbortSignal))) return response('INVALID_REQUEST');
    if(signal?.aborted) return response('CANCELLED');
    if(inFlight) return response('BUSY');
    if(uncertain) return response('RECONCILIATION_REQUIRED');
    if(attempted.has(requestId)) return response('DUPLICATE_REQUEST');
    if(attempted.size>=MAX_ATTEMPTS) return response('SIMULATION_ATTEMPT_LIMIT');
    if(pending) {
      if(t>=pending.expiresAt) {log('approval-expired',t,{id:pending.id});pending=null;paused=true;
        return response('APPROVAL_EXPIRED');}
      return response('AWAITING_APPROVAL',{proposal:copy(pending)});
    }
    if(paused||!active||!policy) return response('PAUSED');
    const target=evaluate(policy,t);
    if(!same(target,active)) return propose(policy,t,'balance-or-eligibility-change');
    if(!target) return response('NO_ELIGIBLE_MODEL');
    const w=ledger[target.provider],reserve=maxCost(target);
    // All checks and reservations happen before the first await. This is
    // atomic only within this instance, NOT across processes or restarts.
    w.heldMicros+=reserve;budgetHeld+=reserve;inFlight=true;attempted.add(requestId);
    log('reserved',t,{requestId,provider:target.provider,model:target.model,reserveMicros:reserve});
    let result;
    try {result=await clients[target.model].plan(contextResult,{signal});}
    catch {result={...response('PROVIDER_UNAVAILABLE'),plan:null,usage:null};}
    // Pre-transport rejections of the existing client are proven local.
    const local=['INVALID_CONTEXT','INVALID_CONTEXT_POLICY','INVALID_REQUEST'];
    const known=result.usage!==null&&result.usage!==undefined&&
      integer(result.usage.inputTokens,MAX_LIMITS.inputTokens)&&
      integer(result.usage.outputTokens,MAX_LIMITS.outputTokens)&&
      !['TOKEN_LIMIT_EXCEEDED','INVALID_USAGE','BILLING_UNCERTAIN'].includes(result.code);
    const actual=known?cost(target,result.usage.inputTokens,result.usage.outputTokens):
      local.includes(result.code)?0:null;
    const finished=time();
    if(actual===null||actual>reserve) {
      uncertain=true;paused=true;
      log('reservation-held',finished,{requestId,provider:target.provider,reserveMicros:reserve,code:result.code});
    } else {
      w.heldMicros-=reserve;budgetHeld-=reserve;w.spentMicros+=actual;budgetSpent+=actual;
      w.lastSettlement=finished;
      log('settled',finished,{requestId,provider:target.provider,simulatedMicros:actual,code:result.code});
    }
    inFlight=false;
    let switchProposal=null;
    if(result.code==='INSUFFICIENT_BALANCE') {
      w.blocked=true;
      if(!uncertain) {
        const next=propose(policy.mode==='auto'?policy:{mode:'auto'},finished,'provider-reported-insufficient-balance');
        switchProposal=next.proposal??null;
      }
    } else if(!result.ok) {
      // Any failure pauses execution. Never turn timeouts / rate limits /
      // malformed replies into fallback; explicit operator action is needed.
      paused=true;
    }
    return {...result,provider:target.provider,model:target.model,adapter:'simulation',
      financial:{reservedMicros:reserve,simulatedChargeMicros:actual!==null&&actual<=reserve?actual:null,
        heldMicros:actual===null||actual>reserve?reserve:0,kind:'fictional-ledger'},
      switchProposal,cost:zero()};
  }
  return Object.freeze({view,requestSelection,decide,refreshWallet,run});
}
module.exports={createSimulationGateway,CATALOG};
