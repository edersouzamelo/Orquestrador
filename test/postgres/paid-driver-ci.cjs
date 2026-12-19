'use strict';
// Only disposable TLS CI service. All values and provider replies synthetic.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {hash}=require('../../lib/orq-billing/provider-contract');
const {demoContext}=require('../../dev/gateway-preview/fixture');
const {openPaidOpenAI}=require('../../server/private-pg/paid.cjs');
const {privatePoolConfig}=require('../../lib/orq-billing/private-pool-config');
const {Pool}=require('../../server/private-pg/node_modules/pg');
const container=process.env.ORQ_TLS_CI_CONTAINER;
if(process.env.GITHUB_ACTIONS!=='true'||!(/^[a-f0-9]{12,64}$/.test(container??''))||!process.env.ORQ_TLS_CI_CA)throw Error('DISPOSABLE_CI_ONLY');
assert.equal(execFileSync('docker',['inspect','--format','{{.Config.Image}}',container],{encoding:'utf8'}).trim(),'postgres:17.6');
const admin=sql=>execFileSync('docker',['exec','-i',container,'psql','-U','postgres','-d','postgres','-X','-v','ON_ERROR_STOP=1','-qAt'],{input:sql,encoding:'utf8'}).trim();
const fixtureKey='sk-fixture-not-a-secret';
const env={ORQ_PG_PROJECT_REF:'abcdefghijklmnopqrst',ORQ_PG_HOST:'db.abcdefghijklmnopqrst.supabase.co',ORQ_PG_PORT:'5432',
 ORQ_PG_USER:'orq_billing_paid_pilot',ORQ_PG_PASSWORD:'orq-paid-local-fixture',ORQ_PG_CA:fs.readFileSync(process.env.ORQ_TLS_CI_CA,'utf8'),
 ORQ_OPENAI_ENABLED:'yes',OPENAI_API_KEY:fixtureKey,OPENAI_PROJECT_ID:'proj_fixture'};
const op=randomUUID(),wallet=randomUUID(),price=randomUUID(),approval=randomUUID(),request=randomUUID(),execution=randomUUID();
const model='gpt-6-luna',ctx=demoContext();
const denied=async(pool,sql,params=[])=>assert.rejects(()=>pool.query(sql,params),e=>e.code==='42501');
(async()=>{
 admin(fs.readFileSync(require('node:path').join(__dirname,'../../lib/orq-billing/paid-gate-draft.sql'),'utf8'));
 // Nothing was enabled by migration; the test provisions only synthetic fixtures.
 assert.equal(admin('select count(*) from orq_billing_api.paid_scope'),'0');
 admin("create role orq_billing_paid_pilot login password 'orq-paid-local-fixture' nosuperuser nocreatedb nocreaterole noreplication nobypassrls; grant orq_billing_paid_worker to orq_billing_paid_pilot;");
 let sends=0;
 const mock=async(url,o)=>{
  sends++;assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(o.headers.authorization,'Bearer '+fixtureKey);
  assert.equal(o.headers['OpenAI-Project'],'proj_fixture');
  assert.equal(admin("select state from orq_billing_draft.attempt where request_id='"+request+"'"),'dispatched');
  return new Response(JSON.stringify({id:'resp_fixture',model,status:'completed',service_tier:'default',
   usage:{input_tokens:100,output_tokens:30,input_tokens_details:{cached_tokens:0}},
   output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify({schema:'orqarq.plan.v1',objective:'synthetic'})}]}]}),
   {headers:{'x-request-id':'req_fixture'}});
 };
 const p=openPaidOpenAI({env,fetchImpl:mock}),paidPool=new Pool(privatePoolConfig(env,'orq_billing_paid_pilot'));
 const simPool=new Pool(privatePoolConfig({...env,ORQ_PG_USER:'orq_billing_pilot',ORQ_PG_PASSWORD:'orq-local-tls-fixture'}));
 const desc=p.transport.describe(ctx,model),opts={operatorId:op,approvalId:approval,requestId:request,model,bodySha256:desc.bodySha256,inputBound:500};
 try{
  admin("insert into orq_billing_draft.operator(id,enabled,paused,day_cap,month_cap,project_cap,issue_cap,execution_cap) values('"+op+"',true,false,0,10000,10000,10000,10000);"+
   "insert into orq_billing_api.paid_scope values('"+op+"','proj_fixture','"+hash(fixtureKey)+"',true);"+
   "insert into orq_billing_api.worker_binding select rolname,oid,'"+op+"'::uuid,true from pg_roles where rolname='orq_billing_paid_pilot';"+
   "insert into orq_billing_draft.price values('"+price+"','openai','"+model+"',100000,500000,now(),now()+interval '1 hour','synthetic',true);"+
   "insert into orq_billing_draft.wallet values('"+wallet+"','"+op+"','openai','fixture',100000,0,now(),now()+interval '1 hour','synthetic',true,false);"+
   "insert into orq_billing_draft.approval values('"+approval+"','"+op+"','"+request+"','"+wallet+"','"+price+"','fixture','EDE-387','"+execution+"','"+desc.bodySha256+"',500,"+desc.outputBound+",true,10000,now(),now()+interval '3 minutes',false);");
  assert.equal((await p.transport.run(ctx,opts)).ok,false);assert.equal(sends,0);
  admin("insert into orq_billing_api.paid_approval values('"+approval+"','"+op+"','proj_fixture','"+hash(fixtureKey)+"');");
  assert.equal((await p.transport.run(ctx,opts)).ok,false);assert.equal(sends,0);
  assert.equal(admin("select count(*) from orq_billing_draft.attempt where operator_id='"+op+"'"),'0');
  admin("update orq_billing_draft.operator set day_cap=10000 where id='"+op+"';");
  const wrong=openPaidOpenAI({env:{...env,OPENAI_API_KEY:'sk-wrong-fixture-key'},fetchImpl:mock});
  try{assert.equal((await wrong.transport.run(ctx,opts)).ok,false);}finally{await wrong.close();}
  assert.equal(sends,0);
  // Explicit cross-role tests with real logins and even a misbound simulator.
  admin("update orq_billing_api.worker_binding set enabled=true,operator_id='"+op+"' where login_role='orq_billing_pilot';");
  await denied(simPool,'select orq_billing_api.inspect_attempt($1::uuid,$2::uuid)',[op,request]);
  await denied(simPool,'select orq_billing_api.claim_paid($1::uuid,$2::uuid,$3::uuid,$4::text,$5::text,$6::text,$7::integer,$8::integer,$9::text,$10::text)',[op,approval,request,desc.bodySha256,'openai',model,500,desc.outputBound,'proj_fixture',hash(fixtureKey)]);
  await denied(paidPool,'select orq_billing_api.finish_simulated($1::uuid,$2::uuid,$3::uuid,$4::text,$5::bigint,$6::bigint,$7::boolean,$8::text,$9::text)',[op,approval,request,desc.bodySha256,0,0,true,'OK','a'.repeat(64)]);
  await denied(paidPool,'select * from orq_billing_api.paid_approval');
  // Concurrent calls with exact same authorization: only one can send.
  const results=await Promise.all([p.transport.run(ctx,opts),p.transport.run(ctx,opts)]);
  assert.equal(results.filter(r=>r.ok).length,1,JSON.stringify(results));assert.equal(sends,1);
  assert.equal(admin("select state||':'||(actual is null)::text||':'||reserved::text from orq_billing_draft.attempt where request_id='"+request+"'"),'held:true:850');
  assert.equal(admin("select code||':'||input_tokens||':'||output_tokens||':'||provider_request_id from orq_billing_api.paid_receipt where request_id='"+request+"'"),'WIRE_RESPONSE_PARSED:100:30:req_fixture');
  assert.equal(admin("select paused from orq_billing_draft.operator where id='"+op+"'"),'t');
  assert.equal((await p.transport.run(ctx,opts)).ok,false);assert.equal(sends,1);
  console.log('PASS paid transport uses actual TLS PostgreSQL claim, budget, project/key, receipt hold, duplicate and cross-lane denial; mock provider only');
 }finally{await p.close();await paidPool.end();await simPool.end();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
