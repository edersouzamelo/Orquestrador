'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {prepareRequest,decodeResponse,hash}=require('../lib/orq-billing/provider-contract');
const {planSchema}=require('../lib/orq-planner/schema');
const request={schema:'orqarq.plan.v1',sourceTrust:'untrusted-data',tools:[],data:'{"fixture":true}',responseSchema:planSchema(['test.js']),maxOutputTokens:1600};
const o=prepareRequest('openai','gpt-6-luna',request),a=prepareRequest('anthropic','claude-haiku-5-5',request);
const plan=JSON.stringify({schema:'orqarq.plan.v1',objective:'synthetic test'});
const ores=()=>({model:o.model,service_tier:'default',status:'completed',usage:{input_tokens:100,output_tokens:50,input_tokens_details:{cached_tokens:0}},output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:plan}]}]});
const ares=()=>({model:a.model,role:'assistant',stop_reason:'end_turn',usage:{input_tokens:100,output_tokens:50,cache_creation_input_tokens:0,cache_read_input_tokens:0,service_tier:'standard',speed:'standard',inference_geo:'global'},content:[{type:'text',text:plan}]});
test('OpenAI unsigned fixed endpoint, no tools/storage, bounded output; deterministic body hash',()=>{const b=JSON.parse(o.body);assert.equal(o.endpoint,'https://api.openai.com/v1/responses');assert.equal(o.networkEnabled,false);assert.equal(b.store,false);assert.equal(b.stream,false);assert.equal(b.max_output_tokens,1600);assert.deepEqual(b.tools,[]);assert.equal(b.text.format.strict,true);assert.equal(o.bodySha256,hash(o.body));assert.equal(o.headers.authorization,undefined);assert.equal(prepareRequest('openai',o.model,request).bodySha256,o.bodySha256);});
test('Anthropic unsigned fixed endpoint, standard tier and structured output without tools',()=>{const b=JSON.parse(a.body);assert.equal(a.endpoint,'https://api.anthropic.com/v1/messages');assert.equal(b.max_tokens,1600);assert.equal(b.service_tier,'standard_only');assert.equal(b.output_config.format.type,'json_schema');assert.equal(b.tools,undefined);assert.equal(a.headers['x-api-key'],undefined);assert.equal(a.networkEnabled,false);});
test('selection allowlist denies wrong provider and arbitrary target',()=>{assert.throws(()=>prepareRequest('other','gpt-6-luna',request));assert.throws(()=>prepareRequest('anthropic','gpt-6-luna',request));});
test('reject tools, excessive input, excessive output, invalid source trust',()=>{for(const override of [{tools:['web']},{data:'x'.repeat(12289)},{maxOutputTokens:1601},{sourceTrust:'trusted'}])assert.throws(()=>prepareRequest('openai',o.model,{...request,...override}));});
test('successful OpenAI wire parse does not declare settled charge or validated plan',()=>{const r=decodeResponse(o,200,ores());assert.equal(r.code,'WIRE_RESPONSE_PARSED');assert.equal(r.usage.inputTokens,100);assert.equal(r.chargeCertain,false);});
test('successful Claude wire parse normalizes usage',()=>{const r=decodeResponse(a,200,ares());assert.equal(r.ok,true);assert.equal(r.usage.outputTokens,50);assert.equal(r.chargeCertain,false);});
test('Claude cache tokens counted but held instead of pricing at base rate',()=>{const r=ares();r.usage.cache_creation_input_tokens=20;r.usage.cache_read_input_tokens=10;const v=decodeResponse(a,200,r);assert.equal(v.usage.inputTokens,130);assert.equal(v.code,'TARIFF_RECONCILIATION_REQUIRED');});
test('OpenAI missing cache detail or cache use requires reconciliation',()=>{for(const c of [undefined,10]){const r=ores();r.usage.input_tokens_details={cached_tokens:c};assert.equal(decodeResponse(o,200,r).code,'TARIFF_RECONCILIATION_REQUIRED');}});
test('unknown or premium service tier held',()=>{for(const tier of [undefined,'priority']){const r=ores();r.service_tier=tier;assert.equal(decodeResponse(o,200,r).code,'TARIFF_RECONCILIATION_REQUIRED');}});
test('unknown and negative usage are not zero',()=>{for(const u of [null,{input_tokens:-1,output_tokens:10}]){const r=ores();r.usage=u;assert.equal(decodeResponse(o,200,r).code,'USAGE_UNKNOWN');}});
test('unknown model or output exceeded hold',()=>{const r=ores();r.model='other';assert.equal(decodeResponse(o,200,r).code,'MODEL_MISMATCH');const s=ores();s.usage.output_tokens=1601;assert.equal(decodeResponse(o,200,s).code,'TOKEN_LIMIT_EXCEEDED');});
test('incomplete responses or refusal never yield a plan',()=>{const r=ores();r.status='incomplete';assert.equal(decodeResponse(o,200,r).code,'INCOMPLETE_RESPONSE');const c=ares();c.stop_reason='refusal';assert.equal(decodeResponse(a,200,c).outputText,null);});
test('tool calls or extra message parts rejected',()=>{const r=ores();r.output.push({type:'function_call'});assert.equal(decodeResponse(o,200,r).code,'UNEXPECTED_OUTPUT');const c=ares();c.content.push({type:'tool_use'});assert.equal(decodeResponse(a,200,c).code,'UNEXPECTED_OUTPUT');});
test('invalid JSON and output bytes rejected',()=>{const r=ores();r.output[0].content[0].text='invalid';assert.equal(decodeResponse(o,200,r).code,'INVALID_PLAN_JSON');const c=ares();c.content[0].text='x'.repeat(8193);assert.equal(decodeResponse(a,200,c).code,'OUTPUT_LIMIT_EXCEEDED');});
test('billing, throttling, permissions, timeouts classified conservatively without raw diagnostics',()=>{for(const [p,status,e,code] of [[o,429,{code:'insufficient_quota'},'INSUFFICIENT_BALANCE'],[a,402,{type:'billing_error'},'BILLING_BLOCKED'],[o,429,{code:'rate_limit_exceeded'},'RATE_LIMIT_OR_PROVIDER_CAP'],[a,429,{type:'rate_limit_error'},'RATE_LIMIT_OR_PROVIDER_CAP'],[o,401,{},'CREDENTIAL_OR_PERMISSION'],[a,504,{},'TIMEOUT'],[a,503,{},'PROVIDER_UNAVAILABLE']]){const r=decodeResponse(p,status,{error:{...e,message:'do not expose'}});assert.equal(r.code,code);assert.equal(r.usage,null);assert.equal(r.chargeCertain,false);assert.ok(!JSON.stringify(r).includes('do not expose'));}});

test('malformed content nodes fail closed, no exceptions',()=>{const r=ores();r.output.push(null);assert.equal(decodeResponse(o,200,r).code,'UNEXPECTED_OUTPUT');const c=ares();c.content=[null];assert.equal(decodeResponse(a,200,c).code,'UNEXPECTED_OUTPUT');});
test('hosted tools, premium speed or alternate geography held',()=>{const r=ores();r.tool_usage={web_search:{num_requests:1}};assert.equal(decodeResponse(o,200,r).code,'TARIFF_RECONCILIATION_REQUIRED');const c=ares();c.usage.speed='fast';assert.equal(decodeResponse(a,200,c).code,'TARIFF_RECONCILIATION_REQUIRED');const d=ares();d.usage.inference_geo='us';assert.equal(decodeResponse(a,200,d).code,'TARIFF_RECONCILIATION_REQUIRED');});
test('missing Claude cache accounting is unknown, not assumed zero',()=>{const c=ares();delete c.usage.cache_read_input_tokens;assert.equal(decodeResponse(a,200,c).code,'USAGE_UNKNOWN');});

const {simulateWireProvider,simulatedEnvelope,normalizeWireSimulation}=require('../lib/orq-billing/wire-simulation');
test('both unsigned wire simulations produce the same deterministic plan and bounded synthetic usage',async()=>{
  for(const p of [o,a]){
    const r=await simulateWireProvider(request,{provider:p.provider,model:p.model,signal:new AbortController().signal});
    assert.equal(r.kind,'success');assert.equal(JSON.parse(r.outputText).schema,'orqarq.plan.v1');
    assert.ok(r.usage.outputTokens<=1600);assert.ok(r.usage.inputTokens>0);
  }
});
test('wire adapter errors never invent verified consumption or alternate automatically',()=>{
  for(const [p,status,e,kind] of [[o,429,{code:'insufficient_quota'},'insufficient-balance'],[a,402,{type:'billing_error'},'insufficient-balance'],[o,429,{},'rate-limited'],[a,503,{},'unavailable'],[o,401,{},'billing-uncertain']]){
    assert.deepEqual(normalizeWireSimulation(p,status,{error:e}),{kind,outputText:null,usage:null});
  }
  const r=simulatedEnvelope(o,{kind:'success',outputText:plan,usage:{inputTokens:100,outputTokens:50}});
  r.usage.input_tokens_details.cached_tokens=10;
  assert.deepEqual(normalizeWireSimulation(o,200,r),{kind:'billing-uncertain',outputText:null,usage:null});
});
test('SQL synthetic fixtures are pinned to the actual unsigned provider bodies',()=>{
  const sql=require('node:fs').readFileSync(require('node:path').join(__dirname,'sql/ledger-wire-test.sql'),'utf8');
  for(const p of [o,a])assert.ok(sql.includes("'"+p.provider+"','"+p.model+"','"+p.bodySha256+"'"));
});
