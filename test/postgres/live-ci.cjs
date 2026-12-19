'use strict';
// Disposable GitHub-hosted Docker service only. No production URL, token,
// role, or data. Every input below is a synthetic test fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawn,execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {createRestrictedPostgresLedger}=require('../../lib/orq-billing/private-postgres');
const {createPersistentSimulationDispatcher}=require('../../lib/orq-gateway/persistent-dispatcher');
const {demoContext}=require('../../dev/gateway-preview/fixture');
const CONTAINER=process.env.ORQ_CI_CONTAINER;
if(process.env.GITHUB_ACTIONS!=='true'||!(/^[a-f0-9]{12,64}$/.test(CONTAINER??'')))throw Error('DISPOSABLE_CI_ONLY');
const image=execFileSync('docker',['inspect','--format','{{.Config.Image}}',CONTAINER],{encoding:'utf8'}).trim();
assert.equal(image,'postgres:17.6');
const ADMIN='orq_ci_admin', A='orq_ci_worker_a', B='orq_ci_worker_b', OUT='orq_ci_outsider';
const DB='orqarq_ci', passwords={ [ADMIN]:'orq-ci-admin-fixture',[A]:'orq-ci-worker-fixture',[B]:'orq-ci-worker-fixture',[OUT]:'orq-ci-worker-fixture'};
const ROOT=path.resolve(__dirname,'../..');
const literal=x=>x===null?'null':typeof x==='number'||typeof x==='boolean'?String(x):"'"+String(x).replaceAll("'","''")+"'";
const render=(sql,values)=>sql.replace(/\$(\d+)/g,(_,i)=>{const n=Number(i)-1;assert.ok(n>=0&&n<values.length);return literal(values[n]);});
const psqlArgs=(user,app)=>['exec','-i','-e','PGHOST=127.0.0.1','-e','PGPORT=5432','-e','PGDATABASE='+DB,'-e','PGUSER='+user,'-e','PGPASSWORD='+passwords[user],'-e','PGAPPNAME='+app,CONTAINER,'psql','-X','-qAt','-v','ON_ERROR_STOP=1'];
function psql(sql,user=ADMIN,app='orq-ci',expectError=false){
 return new Promise((resolve,reject)=>{
  const proc=spawn('docker',psqlArgs(user,app),{stdio:['pipe','pipe','pipe']});let stdout='',stderr='';
  const timer=setTimeout(()=>{proc.kill();reject(Error('CI_QUERY_TIMEOUT '+app));},20000);
  proc.stdout.on('data',d=>stdout+=d);proc.stderr.on('data',d=>stderr+=d);
  proc.on('error',e=>{clearTimeout(timer);reject(e);});
  proc.on('close',code=>{clearTimeout(timer);if(expectError){if(code!==0&&/permission denied|worker scope denied|must be member|SQLSTATE 42501/i.test(stderr))resolve('DENIED');else reject(Error('expected permission denial, code='+code+' '+stderr));}
    else if(code===0)resolve(stdout.trim());else reject(Error('psql '+app+' '+code+' '+stderr));});
  proc.stdin.on('error',()=>{});proc.stdin.end(sql+'\n');
 });
}
const root=(sql)=>psql(sql);
const args=b=>[b.operatorId,b.approvalId,b.requestId,b.bodySha256,b.provider,b.model,b.inputBound,b.outputBound];
const call=(method,values)=>'select orq_billing_api.'+method+'('+values.map(literal).join(',')+');';
async function heldTransaction(sql,user,app,expected){
 const proc=spawn('docker',psqlArgs(user,app),{stdio:['pipe','pipe','pipe']});let stdout='',stderr='',done=false;
 proc.stdin.on('error',()=>{});
 const exit=new Promise(resolve=>{proc.on('close',code=>{done=true;resolve({code,stdout,stderr});});proc.on('error',()=>{done=true;resolve({code:-1,stdout,stderr});});});
 proc.stdout.on('data',d=>stdout+=d);proc.stderr.on('data',d=>stderr+=d);
 proc.stdin.write('BEGIN; SET LOCAL statement_timeout=\'15s\';\n'+sql+'\n');
 for(let i=0;i<100;i++){if(stdout.split(/\r?\n/).includes(expected))return {
   async commit(){proc.stdin.end('COMMIT;\n');const out=await exit;assert.equal(out.code,0,out.stderr);},
   async stop(){if(!done){proc.stdin.end('ROLLBACK;\n');await exit;}}
 };if(done)throw Error('first session failed '+stderr);await new Promise(r=>setTimeout(r,50));}
 proc.kill();throw Error('first session did not acknowledge statement '+stderr);
}
async function observeLock(app){
 for(let i=0;i<40;i++){
  const waiting=await root("select exists(select 1 from pg_stat_activity where application_name="+literal(app)+" and wait_event_type='Lock');");
  if(waiting==='t')return;
  await new Promise(r=>setTimeout(r,50));
 }
 throw Error('did not observe PostgreSQL lock wait '+app);
}
async function concurrent(first,second,userA,userB,want){
 const held=await heldTransaction(first,userA,'orq-ci-first','RESERVED'===want.first?'RESERVED':want.first);
 let later;
 try{
   later=psql(second,userB,'orq-ci-second');later.catch(()=>{});
   await observeLock('orq-ci-second');
   await held.commit();
   assert.equal(await later,want.second);
 }finally{await held.stop();if(later)await later.catch(()=>{});}
}
async function seedOperator(user,cap){
 const operatorId=randomUUID(),executionId=randomUUID();
 await root(`insert into orq_billing_draft.operator values('${operatorId}',true,false,${cap},${cap},${cap},${cap},${cap});
 insert into orq_billing_api.worker_binding select rolname,oid,'${operatorId}',true from pg_roles where rolname='${user}';`);
 return {operatorId,executionId,user,prices:{}};
}
async function approval(op,route,desc){
 const {operatorId,executionId}=op,{provider,model}=route;
 if(!op.prices[model]){
   const price=randomUUID(),wallet=randomUUID();
   await root(`insert into orq_billing_draft.price values('${price}','${provider}','${model}',100000,500000,now()-interval '1 min',now()+interval '1 hour','CI synthetic',true);
   insert into orq_billing_draft.wallet values('${wallet}','${operatorId}','${provider}','CI',100000,0,now()-interval '1 minute',now()+interval '1 hour','CI synthetic',true,false);`);
   op.prices[model]={price,wallet};
 }
 const {price,wallet}=op.prices[model],approvalId=randomUUID(),requestId=randomUUID();
 const b={operatorId,approvalId,requestId,provider,model,bodySha256:desc?.bodySha256??'a'.repeat(64),inputBound:8000,outputBound:1600};
 await root(`insert into orq_billing_draft.approval values('${approvalId}','${operatorId}','${requestId}','${wallet}','${price}','P','I','${executionId}','${b.bodySha256}',8000,1600,true,1600,now(),now()+interval '5 minutes',false);`);
 return b;
}
function scopedLedger(user){
 return createRestrictedPostgresLedger({committedQuery:async(sql,values)=>{
   // Test-only literal rendering into a fresh psql session. The production
   // pool adapter uses bound parameters and explicit COMMIT acknowledgments.
   const out=await psql(render(sql,values)+';',user);
   return {rows:[{result:sql.includes('.inspect_attempt(')?(out?JSON.parse(out):null):out}]};
 }});
}
async function main(){
 const pre=await root("select current_database()||':'||session_user");
 assert.equal(pre,DB+':'+ADMIN);
 await root("create role anon nologin; create role authenticated nologin;");
 await root(fs.readFileSync(path.join(ROOT,'lib/orq-billing/ledger-draft.sql'),'utf8'));
 await root(fs.readFileSync(path.join(ROOT,'lib/orq-billing/ledger-access-draft.sql'),'utf8'));
 for(const role of [A,B,OUT])await root(`create role ${role} login password 'orq-ci-worker-fixture' nosuperuser nocreatedb nocreaterole noreplication nobypassrls; grant orq_billing_worker to ${role};`);
 // Verify actual private login, not SET ROLE from the admin session.
 assert.equal(await psql('select session_user',A),A);
 assert.equal(await psql('select session_user',B),B);
 const opA=await seedOperator(A,1600),opB=await seedOperator(B,20000);
 const route={provider:'openai',model:'gpt-6-luna'};
 const x=await approval(opA,route),y=await approval(opA,route);
 // Two distinct sessions both want the last budget. Actual lock wait is
 // observed in pg_stat_activity before committing the first.
 await concurrent(call('reserve_prepared',args(x)),call('reserve_prepared',args(y)),A,A,{first:'RESERVED',second:'BUDGET_EXCEEDED'});
 assert.equal(await scopedLedger(A).cancel(x),'CANCELLED');
 console.log('PASS independent PostgreSQL sessions: cumulative budget serialization');
 const z=await approval(opA,route);
 await concurrent(call('reserve_prepared',args(z)),call('reserve_prepared',args(z)),A,A,{first:'RESERVED',second:'DUPLICATE'});
 assert.equal(await scopedLedger(A).cancel(z),'CANCELLED');
 console.log('PASS independent PostgreSQL sessions: same request deduplication');
 const p=await approval(opA,route),q=await approval(opB,route);
 const held=await heldTransaction(call('reserve_prepared',args(p)),A,'orq-ci-first','RESERVED');
 try{assert.equal(await psql(call('reserve_prepared',args(q)),B,'orq-ci-distinct'),'RESERVED');await held.commit();}
 finally{await held.stop();}
 assert.equal(await scopedLedger(A).cancel(p),'CANCELLED');assert.equal(await scopedLedger(B).cancel(q),'CANCELLED');
 console.log('PASS concurrent different operators');
 const c1=await approval(opB,route),c2=await approval(opB,route),workerB=scopedLedger(B);
 assert.equal(await workerB.reserve(c1),'RESERVED');assert.equal(await workerB.reserve(c2),'RESERVED');
 await concurrent(call('claim_prepared',args(c1)),call('claim_prepared',args(c2)),B,B,{first:'CLAIMED',second:'DISPATCH_OR_RECONCILIATION_PENDING'});
 assert.equal(await workerB.finish(c1,{inputTokens:100,outputTokens:50,verified:true,code:'OK',planSha256:'b'.repeat(64)}),'SETTLED');
 assert.equal(await workerB.cancel(c2),'CANCELLED');
 console.log('PASS concurrent claims: no parallel dispatch');
 // Connect the actual JS dispatcher via scoped psql calls. New sessions for
 // all operations and new JS instances for inspection and replay attempt.
 for(const m of [route,{provider:'anthropic',model:'claude-haiku-5-5'}]){
  const d=createPersistentSimulationDispatcher({ledger:scopedLedger(B)}),ctx=demoContext(),desc=d.describe(ctx,m);
  const b=await approval(opB,m,desc),opts={operatorId:b.operatorId,approvalId:b.approvalId,requestId:b.requestId,...m};
  const result=await d.run(ctx,opts);assert.equal(result.ok,true,result.code);assert.equal(result.cost.amount,0);
  const fresh=createPersistentSimulationDispatcher({ledger:scopedLedger(B)}),inspected=await fresh.inspect(b.operatorId,b.requestId);
  assert.equal(inspected.attempt.state,'settled');assert.deepEqual(inspected.attempt.history.map(x=>x.state),['reserved','dispatched','settled']);
  assert.equal((await fresh.run(ctx,opts)).code,'DUPLICATE');
 }
 console.log('PASS both wire simulations, live scoped SQL calls and persisted history');
 // No browser/admin access or cross-operator requests.
 assert.equal(await psql("select * from orq_billing_draft.attempt",A,'deny',true),'DENIED');
 assert.equal(await psql("select * from orq_billing_api.worker_binding",A,'deny',true),'DENIED');
 assert.equal(await psql("set role orq_billing_fn_owner",A,'deny',true),'DENIED');
 assert.equal(await psql(call('inspect_attempt',[opB.operatorId,c1.requestId]),A,'deny',true),'DENIED');
 assert.equal(await psql(call('reserve_prepared',args(x)),OUT,'deny',true),'DENIED');
 assert.equal(await psql("update orq_billing_draft.operator set day_cap=100000",A,'deny',true),'DENIED');
 assert.equal(await root("select not has_schema_privilege('authenticated','orq_billing_api','usage') and not has_schema_privilege('anon','orq_billing_api','usage')"),'t');
 // Revocation is applied by admin and takes effect on next request.
 await root("update orq_billing_api.worker_binding set enabled=false where login_role='"+A+"';");
 assert.equal(await psql(call('inspect_attempt',[opA.operatorId,x.requestId]),A,'deny',true),'DENIED');
 console.log('PASS least-privilege actual login, cross-operator denial and revocation');
 console.log('PASS: DISPOSABLE POSTGRESQL LIVE TESTS, no provider API or production database');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
