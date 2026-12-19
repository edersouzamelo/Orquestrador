'use strict';
// Server-only configuration builder. No network call and no default secret.
const {X509Certificate}=require('node:crypto');
const {createPrivatePostgresLedger}=require('./private-postgres');
const ROLE='orq_billing_pilot';
function privatePoolConfig(env,role=ROLE){
  const invalid=()=>{throw Error('INVALID_PRIVATE_POOL_CONFIGURATION');};
  if(![ROLE,'orq_billing_paid_pilot'].includes(role))invalid();
  const ref=env?.ORQ_PG_PROJECT_REF,host=env?.ORQ_PG_HOST,port=env?.ORQ_PG_PORT;
  const user=env?.ORQ_PG_USER,password=env?.ORQ_PG_PASSWORD,ca=env?.ORQ_PG_CA;
  if(typeof ref!=='string'||!/^[a-z0-9]{20}$/.test(ref)||typeof host!=='string')invalid();
  // Direct connection or explicitly provisioned Supavisor session pooler.
  // Session mode retains ordinary PostgreSQL semantics for this pilot.
  const direct=host===`db.${ref}.supabase.co`&&user===role;
  const pooler=/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host)&&user===`${role}.${ref}`;
  if(!(direct||pooler)||port!=='5432'||typeof password!=='string'||!password.trim()||typeof ca!=='string')invalid();
  try{new X509Certificate(ca);}catch{invalid();}
  return {host,port:5432,database:'postgres',user,password,
    ssl:{ca,rejectUnauthorized:true,servername:host},max:2,
    connectionTimeoutMillis:5000,idleTimeoutMillis:10000,allowExitOnIdle:true,
    application_name:'orqarq_private_pilot'};
}
function createConfiguredPrivateLedger({Pool,env}={}){
  if(typeof Pool!=='function')throw Error('INVALID_PRIVATE_DRIVER');
  const pool=new Pool(privatePoolConfig(env));
  return {ledger:createPrivatePostgresLedger({pool}),close:()=>pool.end()};
}
module.exports={privatePoolConfig,createConfiguredPrivateLedger};
