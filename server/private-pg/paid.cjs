'use strict';
// Server-only factory, no route or default connection/transport.
// Separate PG login and existing TLS policy, even if the old login is configured.
const {Pool}=require('pg');
const {privatePoolConfig}=require('../../lib/orq-billing/private-pool-config');
const {createPaidPostgresLedger}=require('../../lib/orq-billing/paid-postgres');
const {createOpenAITransport}=require('../openai/transport.cjs');
function openPaidOpenAI({env={},fetchImpl}={}){
 const pool=new Pool({...privatePoolConfig(env,'orq_billing_paid_pilot'),query_timeout:10000});
 pool.on('error',()=>{});
 return {transport:createOpenAITransport({env,fetchImpl,paidLedger:createPaidPostgresLedger({pool})}),close:()=>pool.end()};
}
module.exports={openPaidOpenAI};
