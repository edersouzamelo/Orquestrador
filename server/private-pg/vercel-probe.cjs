'use strict';
// Candidate server adapter only. Not a deployed route or a general SQL RPC.
const {createHash,timingSafeEqual}=require('node:crypto');
const {proveDisabledConnection}=require('./index.cjs');
function tokenMatches(header,expected){
 if(typeof expected!=='string'||!(/^[a-f0-9]{64}$/.test(expected)))return false;
 if(typeof header!=='string'||!(/^Bearer [A-Za-z0-9_-]{43,128}$/.test(header)))return false;
 const actual=createHash('sha256').update(header.slice(7)).digest();
 return timingSafeEqual(actual,Buffer.from(expected,'hex'));
}
function createProbeHandler({env,prove=proveDisabledConnection}={}){
 return async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  // No effect outside explicitly enabled production-scoped server runtime.
  // Never allow actual Civil credentials in Preview or Development.
  if(env?.VERCEL_ENV!=='production'||env?.ORQ_PRIVATE_PROBE_ENABLED!=='yes'||req?.method!=='POST'||!tokenMatches(req.headers?.authorization,env?.ORQ_PRIVATE_PROBE_TOKEN_SHA256)){
   res.statusCode=404;return res.end();
  }
  res.setHeader('Content-Type','application/json; charset=utf-8');
  try{
   // Fixed probe, no body, arbitrary SQL, provider dispatch, or input from client.
   const r=await prove(env);const ok=r?.ok===true&&r.tlsVerified===true&&r.restrictedIdentity===true&&r.restrictedTables===true&&r.disabledOrOutOfScopeRequest===true;
   res.statusCode=ok?200:503;return res.end(JSON.stringify({ok}));
  }catch{res.statusCode=503;return res.end(JSON.stringify({ok:false}));}
 };
}
module.exports={createProbeHandler};
