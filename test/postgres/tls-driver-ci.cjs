'use strict';
// Test-only. GitHub hosted disposable service, fixture credentials.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const dns=require('node:dns').promises;
const {execFileSync}=require('node:child_process');
const {rootCertificates}=require('node:tls');
const {proveDisabledConnection,openPrivateLedger}=require('../../server/private-pg/index.cjs');
const HOST='db.abcdefghijklmnopqrst.supabase.co';
const ALT='db.zyxwvutsrqponmlkjihg.supabase.co';
const CONTAINER=process.env.ORQ_TLS_CI_CONTAINER;
const caPath=process.env.ORQ_TLS_CI_CA;
if(process.env.GITHUB_ACTIONS!=='true'||!(/^[a-f0-9]{12,64}$/.test(CONTAINER??''))||!caPath)throw Error('DISPOSABLE_CI_ONLY');
const image=execFileSync('docker',['inspect','--format','{{.Config.Image}}',CONTAINER],{encoding:'utf8'}).trim();
assert.equal(image,'postgres:17.6');
const env={ORQ_PG_PROJECT_REF:'abcdefghijklmnopqrst',ORQ_PG_HOST:HOST,ORQ_PG_PORT:'5432',ORQ_PG_USER:'orq_billing_pilot',ORQ_PG_PASSWORD:'orq-local-tls-fixture',ORQ_PG_CA:fs.readFileSync(caPath,'utf8')};
const admin=sql=>execFileSync('docker',['exec','-i',CONTAINER,'psql','-U','postgres','-d','postgres','-X','-v','ON_ERROR_STOP=1','-qAt'],{input:sql,encoding:'utf8'}).trim();
(async()=>{
 for(const host of [HOST,ALT])assert.equal((await dns.lookup(host)).address,'127.0.0.1');
 const proof=await proveDisabledConnection(env);assert.deepEqual(proof,{ok:true,tlsVerified:true,restrictedIdentity:true,restrictedTables:true,disabledOrOutOfScopeRequest:true});
 console.log('PASS real pg Pool: TLS verified, restricted login and prohibited operations denied');
 assert.equal((await proveDisabledConnection({...env,ORQ_PG_CA:rootCertificates[0]})).ok,false);
 assert.equal((await proveDisabledConnection({...env,ORQ_PG_HOST:ALT,ORQ_PG_PROJECT_REF:'zyxwvutsrqponmlkjihg'})).ok,false);
 assert.equal((await proveDisabledConnection({...env,ORQ_PG_PASSWORD:'invalid-fixture'})).ok,false);
 console.log('PASS untrusted CA, wrong TLS hostname, wrong password all fail closed');
 // Demonstrate a real driver's path to the existing transaction adapter, using
 // only synthetic data and a temporary test binding in the disposable DB.
 const op=admin('select id from orq_billing_draft.operator');
 const req='00000000-0000-0000-0000-000000000001';
 admin("update orq_billing_api.worker_binding set enabled=true where login_role='orq_billing_pilot';");
 const first=openPrivateLedger(env);try{assert.equal(await first.ledger.inspect(op,req),null);}finally{await first.close();}
 admin("update orq_billing_api.worker_binding set enabled=false where login_role='orq_billing_pilot';");
 const fresh=openPrivateLedger(env);try{await assert.rejects(()=>fresh.ledger.inspect(op,req),/LEDGER_COMMIT_UNCERTAIN/);}finally{await fresh.close();}
 assert.equal(admin("select count(*) from orq_billing_draft.attempt"),'0');
 console.log('PASS real parameterized private adapter, revocation and zero attempts');
})().catch(e=>{console.error(e.message);process.exitCode=1;});
