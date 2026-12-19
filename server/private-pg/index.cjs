'use strict';
// Server-only: exact locked pg driver, no LLM or public API handler.
const {Pool}=require('pg');
const {privatePoolConfig}=require('../../lib/orq-billing/private-pool-config');
const {createPrivatePostgresLedger}=require('../../lib/orq-billing/private-postgres');
function poolFor(env){
 const pool=new Pool({...privatePoolConfig(env),query_timeout:10000});
 // A disconnected idle client is not allowed to crash the server or expose diagnostics.
 pool.on('error',()=>{});
 return pool;
}
function openPrivateLedger(env){
 const pool=poolFor(env);
 return {ledger:createPrivatePostgresLedger({pool}),close:()=>pool.end()};
}
async function proveDisabledConnection(env){
 let pool,client,stage='CONFIG';
 try{
  pool=poolFor(env);stage='CONNECT';client=await pool.connect();
  stage='TLS';const stream=client.connection?.stream;
  if(!stream?.encrypted||stream.authorized!==true)throw Error('TLS_REQUIRED');
  stage='IDENTITY';
  const result=await client.query(`select session_user::text as session_role,current_user::text as effective_role,
    current_database() as database_name,not (rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls) as restricted
    from pg_catalog.pg_roles where rolname=session_user`);
  const identity=result.rows[0];
  if(result.rowCount!==1||identity.session_role!=='orq_billing_pilot'||identity.effective_role!==identity.session_role||identity.database_name!=='postgres'||identity.restricted!==true)throw Error('IDENTITY_DENIED');
  stage='SCOPE';
  // Each negative checks PostgreSQL privilege enforcement rather than relying on a manifest.
  // No rows of the existing application are queried and no data is written.
  const denied=async(sql,values)=>{
    try{await client.query(sql,values);}catch(e){if(e.code==='42501')return;throw e;}
    throw Error('EXPECTED_DENIAL');
  };
  await denied('select 1 from orq_billing_draft.operator where false');
  await denied('select 1 from orq_billing_api.worker_binding where false');
  await denied('set role orq_billing_fn_owner');
  const schema=await client.query(`select has_schema_privilege(session_user,'orq_billing_api','USAGE') as api_allowed,
    not has_schema_privilege(session_user,'orq_billing_draft','USAGE') as ledger_denied`);
  if(schema.rows[0]?.api_allowed!==true||schema.rows[0]?.ledger_denied!==true)throw Error('UNEXPECTED_SCHEMA_SCOPE');
  stage='DISABLED_BINDING';
  await denied('select orq_billing_api.inspect_attempt($1::uuid,$2::uuid)', ['00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000']);
  return {ok:true,tlsVerified:true,restrictedIdentity:true,restrictedTables:true,disabledOrOutOfScopeRequest:true};
 }catch{return {ok:false,stage};}
 finally{if(client)client.release(true);if(pool)await pool.end();}
}
module.exports={openPrivateLedger,proveDisabledConnection};
