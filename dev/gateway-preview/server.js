'use strict';

const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {createSimulationGateway}=require('../../lib/orq-gateway/gateway');
const {officialSimulation}=require('../../lib/orq-planner/pilot');
const {demoContext}=require('./fixture');

const ROOT=path.resolve(__dirname,'../..');
const ASSETS=Object.freeze({
  '/':['dev/gateway-preview/preview.html','text/html; charset=utf-8'],
  '/preview.js':['dev/gateway-preview/preview.js','text/javascript; charset=utf-8'],
  '/preview.css':['dev/gateway-preview/preview.css','text/css; charset=utf-8'],
  '/selector.js':['ui/orq-gateway/selector.js','text/javascript; charset=utf-8'],
  '/selector.css':['ui/orq-gateway/selector.css','text/css; charset=utf-8']
});
const CSP="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const own=(obj,k)=>Object.prototype.hasOwnProperty.call(obj,k);
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===keys.length&&keys.every(k=>own(obj,k));
const fail=code=>({ok:false,code,mode:'simulation',cost:{currency:'USD',amount:0,kind:'simulated-zero'}});

function createPreviewService() {
  // This service is a one-process local test harness. A simulated user
  // name is never an authenticated identity or authority to spend.
  let gateway,scenario='normal',busy=false,session=0,transportCalls={anthropic:0,openai:0};
  function transport(provider) {
    return async(request,options)=>{
      transportCalls[provider]++;
      const current=scenario;scenario='normal';
      if(current==='credit') return {kind:'insufficient-balance',usage:{inputTokens:0,outputTokens:0},outputText:null};
      if(current==='rate') return {kind:'rate-limited',usage:{inputTokens:0,outputTokens:0},outputText:null};
      if(current==='uncertain') return {kind:'billing-uncertain',usage:null,outputText:null};
      return officialSimulation(request,options);
    };
  }
  function reset() {
    session++;
    scenario='normal';
    transportCalls={anthropic:0,openai:0};
    const t=Date.now();
    const wallet=balanceMicros=>({balanceMicros,observedAt:t-1000,expiresAt:t+86400000});
    gateway=createSimulationGateway({wallets:{anthropic:wallet(15000000),openai:wallet(5000000)},
      budgetMicros:50000,transports:{anthropic:transport('anthropic'),openai:transport('openai')}});
  }
  reset();
  function view() {
    return {session,transportCalls:{...transportCalls},...gateway.view()};
  }
  async function action(data) {
    if(busy) return fail('BUSY');
    if(!data||typeof data!=='object'||Array.isArray(data)) return fail('INVALID_REQUEST');
    if(!Number.isSafeInteger(data.session)||data.session!==session) return fail('STALE_SESSION');
    busy=true;
    try {
      switch(data.action) {
        case 'select':
          if(!exact(data,['session','action','choice'])) return fail('INVALID_REQUEST');
          return gateway.requestSelection(data.choice);
        case 'decide':
          if(!exact(data,['session','action','proposalId','decision'])||
            typeof data.proposalId!=='string') return fail('INVALID_REQUEST');
          return gateway.decide(data.proposalId,data.decision,'operador-local-simulado');
        case 'run': {
          if(!exact(data,['session','action','requestId','scenario'])||
            typeof data.requestId!=='string'||!['normal','credit','rate','uncertain'].includes(data.scenario))
            return fail('INVALID_REQUEST');
          scenario=data.scenario;
          try {
            const result=await gateway.run(demoContext(),{requestId:data.requestId});
            // The UI needs no source snippets or plan content; expose only a
            // fixed status, selected model, cost and synthetic accounting.
            const {ok,code,mode,provider,model,cost,financial,switchProposal}=result;
            return {ok,code,mode,provider,model,cost,financial,switchProposal};
          } finally {scenario='normal';}
        }
        case 'deplete': {
          if(!exact(data,['session','action'])||!gateway.view().active) return fail('INVALID_REQUEST');
          const p=gateway.view().active.provider,t=Date.now();
          const r=gateway.refreshWallet(p,{balanceMicros:0,observedAt:t,expiresAt:t+86400000});
          if(!r.ok)return r;
          // Re-evaluate and propose, but never call an adapter from this action.
          const next=gateway.requestSelection({mode:'auto'});
          return {...next,scenario:'wallet-depleted'};
        }
        case 'reset':
          if(!exact(data,['session','action']))return fail('INVALID_REQUEST');
          if(gateway.view().inFlight)return fail('BUSY');
          reset();return {ok:true,code:'RESET',mode:'simulation',cost:{currency:'USD',amount:0}};
        default:return fail('INVALID_REQUEST');
      }
    } finally {busy=false;}
  }
  return Object.freeze({view,action});
}

function createPreviewServer() {
  const service=createPreviewService();
  const nonce=randomBytes(32).toString('hex');
  function headers(res,type,status=200) {
    res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
      'Content-Security-Policy':CSP,'Cross-Origin-Resource-Policy':'same-origin',
      'X-Frame-Options':'DENY'});
  }
  function json(res,status,value) {headers(res,'application/json; charset=utf-8',status);res.end(JSON.stringify(value));}
  const server=http.createServer(async(req,res)=>{
    try {
      const origin='http://127.0.0.1:'+server.address().port;
      // Loopback bind plus Host/Origin checks mitigate accidental exposure
      // and local DNS rebinding. There is no production authentication here.
      if(req.headers.host!==origin.slice(7))return json(res,403,fail('FORBIDDEN'));
      if(req.headers.origin&&req.headers.origin!==origin)return json(res,403,fail('FORBIDDEN'));
      if(req.headers['sec-fetch-site']&& !['same-origin','none'].includes(req.headers['sec-fetch-site']))
        return json(res,403,fail('FORBIDDEN'));
      if(req.method==='GET'&&req.url==='/api/demo/state') {
        return json(res,200,{state:service.view(),nonce});
      }
      if(req.method==='POST'&&req.url==='/api/demo/action') {
        if(req.headers.origin!==origin||req.headers['x-orq-demo-nonce']!==nonce||
          req.headers['content-type']!=='application/json')return json(res,403,fail('FORBIDDEN'));
        let data='',bytes=0;
        for await(const chunk of req){
          bytes+=chunk.length;if(bytes>4096){json(res,413,fail('INVALID_REQUEST'));return;}
          data+=chunk.toString('utf8');
        }
        let parsed;try{parsed=JSON.parse(data);}catch{return json(res,400,fail('INVALID_REQUEST'));}
        const result=await service.action(parsed);
        return json(res,200,{result,state:service.view()});
      }
      if(req.method==='GET'&&own(ASSETS,req.url)) {
        const [file,type]=ASSETS[req.url];
        const data=await fs.readFile(path.join(ROOT,file));
        headers(res,type);return res.end(data);
      }
      return json(res,404,fail('NOT_FOUND'));
    } catch {
      if(!res.headersSent)json(res,500,fail('DEMO_ERROR'));
      else res.end();
    }
  });
  server.requestTimeout=15000;server.headersTimeout=10000;
  return server;
}

function listen(port=0) {
  if(!Number.isInteger(port)||port<0||port>65535)throw Error('INVALID_PORT');
  const server=createPreviewServer();
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,'127.0.0.1',()=>resolve(server));
  });
}
if(require.main===module) {
  const port=process.argv[2]===undefined?4173:Number(process.argv[2]);
  listen(port).then(s=>console.log('OrqArq | Prévia local em http://127.0.0.1:'+s.address().port))
    .catch(()=>{console.error('Não foi possível iniciar a prévia local.');process.exitCode=1;});
}
module.exports={createPreviewService,createPreviewServer,listen};
