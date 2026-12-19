'use strict';

// Generates a rollback-only PostgreSQL proof from the exact statements and
// parameters emitted by the server adapter. Synthetic fixtures only. The
// recording driver provides expected replies to the Node dispatcher; replay
// asserts the real SQL produces the same replies. Not a live DB driver test.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createPersistentSimulationDispatcher}=require('../../lib/orq-gateway/persistent-dispatcher');
const {createPostgresLedger}=require('../../lib/orq-billing/postgres-ledger');
const {createSimulationGateway}=require('../../lib/orq-gateway/gateway');
const {demoContext}=require('../../dev/gateway-preview/fixture');
const literal=x=>x===null?'null':typeof x==='number'||typeof x==='boolean'?String(x):"'"+String(x).replaceAll("'","''")+"'";
const replay=(sql,params)=>sql.replace(/\$(\d+)/g,(_,i)=>literal(params[Number(i)-1]));
async function main(){
  const statements=[];
  const t=Date.now(),wallet=balanceMicros=>({balanceMicros,observedAt:t,expiresAt:t+86400000});
  const selector=createSimulationGateway({wallets:{anthropic:wallet(100000),openai:wallet(50000)},budgetMicros:100000,clock:()=>t});
  const op=randomUUID(),exec=randomUUID(),ctx=demoContext();
  statements.push(`insert into orq_billing_draft.operator values('${op}',true,false,10000,10000,10000,10000,10000);`);
  for(const choice of [{mode:'auto'},{mode:'manual',model:'gpt-6-luna'}]){
    const proposed=selector.requestSelection(choice);assert.equal(proposed.code,'AWAITING_APPROVAL');
    assert.equal(selector.decide(proposed.proposal.id,'approve','synthetic-test').code,'READY');
    const route=selector.view().active;
    const responses=['RESERVED','CLAIMED','SETTLED','DUPLICATE'];
    const committedQuery=async(sql,params)=>{
      assert.ok(responses.length);const expected=responses.shift();
      statements.push(`if (${replay(sql,params)}) is distinct from ${literal(expected)} then raise exception 'dispatcher ${expected}'; end if;`);
      return {rows:[{result:expected}]};
    };
    const newDispatcher=()=>createPersistentSimulationDispatcher({ledger:createPostgresLedger({committedQuery})});
    const d=newDispatcher(),desc=d.describe(ctx,route),a=randomUUID(),req=randomUUID(),w=randomUUID(),price=randomUUID();
    statements.push(`insert into orq_billing_draft.price values('${price}','${route.provider}','${route.model}',100000,500000,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour','TEST fixture',true);`);
    statements.push(`insert into orq_billing_draft.wallet values('${w}','${op}','${route.provider}','TEST',10000,100,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour','TEST fixture',true,false);`);
    statements.push(`insert into orq_billing_draft.approval values('${a}','${op}','${req}','${w}','${price}','P','I','${exec}','${desc.bodySha256}',8000,1600,true,1600,t,t+interval '5 minutes',false);`);
    const opts={operatorId:op,approvalId:a,requestId:req,...route};
    const result=await d.run(ctx,opts);assert.equal(result.ok,true);
    // A new instance must ask the database; it cannot retry or regenerate.
    assert.equal((await newDispatcher().run(ctx,opts)).code,'DUPLICATE');
    assert.equal(responses.length,0);
    statements.push(`if orq_billing_draft.inspect_attempt('${op}','${req}')->>'state' is distinct from 'settled' then raise exception 'restart state'; end if;`);
    statements.push(`if (select array_agg(state order by id) from orq_billing_draft.attempt_event where operator_id='${op}' and request_id='${req}') is distinct from array['reserved','dispatched','settled'] then raise exception 'restart history'; end if;`);
    statements.push(`if (select actual from orq_billing_draft.attempt where operator_id='${op}' and request_id='${req}') is distinct from orq_billing_draft.cost(${result.usage.inputTokens},${result.usage.outputTokens},100000,500000) then raise exception 'wrong simulated actual'; end if;`);
  }
  console.log("do $$ declare t timestamptz:=clock_timestamp(); begin\n"+statements.join('\n')+"\nend$$;\nselect 'PASS: actual dispatcher SQL replay, both selected routes and duplicate after new instance' as result;");
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
