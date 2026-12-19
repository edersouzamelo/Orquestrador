'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {rootCertificates}=require('node:tls');
const {privatePoolConfig,createConfiguredPrivateLedger}=require('../lib/orq-billing/private-pool-config');
const sql=()=>execFileSync(process.execPath,[path.join(__dirname,'../lib/orq-billing/generate-civil-migration.js')],{encoding:'utf8'});
test('Civil migration restricts ACLs AS function owner before revoking SET and defaults to disabled',()=>{
 const s=sql();
 const fragments=['grant orq_billing_fn_owner to postgres with inherit false, set true;','set role orq_billing_fn_owner;','revoke all on all functions in schema orq_billing_api from public,anon,authenticated,orq_billing_worker,service_role;','reset role;','revoke set option for orq_billing_fn_owner from postgres;','create role orq_billing_pilot nologin'];
 let previous=-1;for(const x of fragments){const i=s.indexOf(x);assert.ok(i>previous,x);previous=i;}
 for(const marker of ['PILOT_MUST_BE_DISABLED_AND_EMPTY','UNEXPECTED_APP_TABLE_ACCESS','UNEXPECTED_EXTERNAL_DEFINER','UNEXPECTED_API_FUNCTION_COUNT','WEB_ROLE_EXPOSURE','RLS_MISSING'])assert.ok(s.includes(marker));
 assert.doesNotMatch(s,/create role orq_billing_pilot[^;]*\bpassword\b/i);
});
const ref='abcdefghijklmnopqrst';
const env={ORQ_PG_PROJECT_REF:ref,ORQ_PG_HOST:`db.${ref}.supabase.co`,ORQ_PG_PORT:'5432',ORQ_PG_USER:'orq_billing_pilot',ORQ_PG_PASSWORD:'synthetic-test-fixture',ORQ_PG_CA:rootCertificates[0]};
test('pool config enforces dedicated login, TLS certificate verification and bounded connections',()=>{
 const config=privatePoolConfig(env);assert.equal(config.ssl.rejectUnauthorized,true);assert.equal(config.ssl.servername,env.ORQ_PG_HOST);assert.equal(config.max,2);assert.equal(config.database,'postgres');
 const session={...env,ORQ_PG_HOST:'aws-0-test-region.pooler.supabase.com',ORQ_PG_USER:`orq_billing_pilot.${ref}`};assert.equal(privatePoolConfig(session).port,5432);
});
test('pool config rejects admin, external host, mismatched project, non-session mode and missing CA or credentials',()=>{
 for(const bad of [{ORQ_PG_USER:'postgres'},{ORQ_PG_HOST:'example.com'},{ORQ_PG_USER:'orq_billing_pilot.otherproject',ORQ_PG_HOST:'aws-0-test-region.pooler.supabase.com'},{ORQ_PG_PORT:'6543'},{ORQ_PG_CA:'wrong'},{ORQ_PG_PASSWORD:''},{ORQ_PG_PROJECT_REF:'differentprojectrefx'}])assert.throws(()=>privatePoolConfig({...env,...bad}),/INVALID_PRIVATE_POOL_CONFIGURATION/);
});
test('driver is injected, only creates one scoped pool, and supports shutdown',async()=>{
 let created=0,closed=0;class FakePool{constructor(c){created++;assert.equal(c.user,'orq_billing_pilot');}connect(){throw Error('NO_NETWORK');}async end(){closed++;}}
 const {ledger,close}=createConfiguredPrivateLedger({Pool:FakePool,env});assert.ok(ledger);assert.equal(created,1);await close();assert.equal(closed,1);
});
