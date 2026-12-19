'use strict';
// Server-only bridge. The pool must be dedicated to the restricted worker
// login, pointing at the private API. No connection string, key or network
// transport is provisioned in this module. Each call commits independently.
const {createPostgresLedger}=require('./postgres-ledger');
const PREFIX='select orq_billing_draft.';
const METHODS=new Set(['reserve_prepared','claim_prepared','finish_simulated','cancel_reserved','inspect_attempt','recover_abandoned']);
function createQueryFor({pool}={},methods){
  if(!pool||typeof pool.connect!=='function')throw Error('INVALID_PRIVATE_POOL');
  return async(sql,values)=>{
    const found=typeof sql==='string'&&sql.match(/^select orq_billing_api\.([a-z_]+)\((?:\$\d+::(?:uuid|text|integer|bigint|boolean))(?:,\$\d+::(?:uuid|text|integer|bigint|boolean))*\) as result$/);
    if(!found||!methods.has(found[1])||!Array.isArray(values)||values.length!==(sql.match(/\$\d+/g)||[]).length)throw Error('INVALID_PRIVATE_STATEMENT');
    let client,success=false;
    try{
      client=await pool.connect();
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '10s'");
      await client.query("SET LOCAL lock_timeout = '5s'");
      // Privately scoped entry point. Values are always bound parameters.
      const result=await client.query(sql,values);
      const committed=await client.query('COMMIT');
      if(committed?.command!=='COMMIT')throw Error('COMMIT_NOT_CONFIRMED');
      success=true;return result;
    }catch{
      // Destroy the connection on any uncertain result; no retry, no second
      // query against a potentially committed action, no raw database errors.
      throw Error('LEDGER_COMMIT_UNCERTAIN');
    }finally{if(client)client.release(!success);}
  };
}
function createCommittedQuery(config){return createQueryFor(config,METHODS);}
function createPaidCommittedQuery(config){return createQueryFor(config,new Set(['claim_paid','record_paid_receipt']));}
function createRestrictedPostgresLedger({committedQuery}={}){
  if(typeof committedQuery!=='function')throw Error('INVALID_PRIVATE_DRIVER');
  return createPostgresLedger({committedQuery:(sql,values)=>{
    if(!sql.startsWith(PREFIX))throw Error('INVALID_PRIVATE_STATEMENT');
    return committedQuery('select orq_billing_api.'+sql.slice(PREFIX.length),values);
  }});
}
function createPrivatePostgresLedger({pool}={}){
  return createRestrictedPostgresLedger({committedQuery:createCommittedQuery({pool})});
}
module.exports={createPrivatePostgresLedger,createRestrictedPostgresLedger,createCommittedQuery,createPaidCommittedQuery};
