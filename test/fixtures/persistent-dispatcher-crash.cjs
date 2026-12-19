'use strict';

// TEST DOUBLE ONLY. File-backed SQLite is used to interrupt and restart real
// Node worker processes. PostgreSQL functions are tested separately by replay;
// this deliberately does not implement PostgreSQL budget/approval semantics.
const {DatabaseSync}=require('node:sqlite');
const {createPersistentSimulationDispatcher}=require('../../lib/orq-gateway/persistent-dispatcher');
const {createPostgresLedger}=require('../../lib/orq-billing/postgres-ledger');
const {demoContext}=require('../../dev/gateway-preview/fixture');
const [file,action,crashAt]=process.argv.slice(2);
const db=new DatabaseSync(file);
db.exec('pragma synchronous=FULL; create table if not exists fixture (request_id text primary key,state text not null); create table if not exists calls (id integer primary key, method text not null);');
const opts={operatorId:'10000000-0000-4000-8000-000000000001',approvalId:'10000000-0000-4000-8000-000000000002',requestId:'10000000-0000-4000-8000-000000000003',provider:'openai',model:'gpt-6-luna'};
const ledger=createPostgresLedger({committedQuery:async(sql,values)=>{
  const method=sql.match(/orq_billing_draft\.([a-z_]+)\(/)?.[1];
  db.exec('begin immediate');
  let result;
  try{
    db.prepare('insert into calls(method) values(?)').run(method);
    const current=db.prepare('select state from fixture where request_id=?').get(opts.requestId);
    switch(method){
      case 'reserve_prepared':
        if(current)result='DUPLICATE';
        else{db.prepare("insert into fixture values(?,'reserved')").run(opts.requestId);result='RESERVED';}
        break;
      case 'claim_prepared':
        if(current?.state!=='reserved')result='NO_CLAIM';
        else{db.prepare("update fixture set state='dispatched' where request_id=?").run(opts.requestId);result='CLAIMED';}
        break;
      case 'finish_simulated':
        if(current?.state!=='dispatched')result='NO_SETTLEMENT';
        else{db.prepare("update fixture set state='settled' where request_id=?").run(opts.requestId);result='SETTLED';}
        break;
      case 'inspect_attempt':
        result=current??null;break;
      default:throw Error('unexpected fixture operation');
    }
    db.exec('commit');
  }catch(e){db.exec('rollback');throw e;}
  // Deliberately terminate *after* the fixture commit and before the worker
  // receives the acknowledgement; no cleanup or application-level retry.
  if(method===crashAt)process.exit(73);
  return {rows:[{result}]};
}});
(async()=>{
  const d=createPersistentSimulationDispatcher({ledger});
  if(action==='run')console.log(JSON.stringify(await d.run(demoContext(),opts)));
  else if(action==='inspect')console.log(JSON.stringify(await d.inspect(opts.operatorId,opts.requestId)));
  else throw Error('invalid test action');
  db.close();
})().catch(()=>{db.close();process.exitCode=1;});
