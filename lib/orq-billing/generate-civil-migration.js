'use strict';
// Pure generation of a candidate migration. No secret or network.
// Actual submission requires explicit target project and maintenance review.
const fs=require('node:fs');
const path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
const ledger=read('ledger-draft.sql');
const source=read('ledger-access-draft.sql');
const needle='create schema orq_billing_api;';
if(source.split(needle).length!==2)throw Error('ROLE_PROVISION_ANCHOR_CHANGED');
let adapted=source.replace(needle,
"-- Managed Postgres administrator needs SET membership for ownership transfer.\n"+
"grant orq_billing_fn_owner to postgres with inherit false, set true;\n"+needle);
// Supabase postgres is not superuser; after ownership transfer ACLs
// must explicitly be changed AS the new owner. Otherwise GRANT/REVOKE
// can warn without changing privileges. Fail closed with the SQL checks.
const aclAnchor='revoke all on all functions in schema orq_billing_api from public,anon,authenticated,orq_billing_worker;';
if(adapted.split(aclAnchor).length!==2)throw Error('ACL_ANCHOR_CHANGED');
adapted=adapted.replace(aclAnchor,'set role orq_billing_fn_owner;\n'+aclAnchor.replace('orq_billing_worker;','orq_billing_worker,service_role;'))+'\nreset role;\n';
process.stdout.write("-- EDE-388/389 Civil disabled additive installation; no activation.\n"+
 ledger+'\n'+adapted+"\nrevoke set option for orq_billing_fn_owner from postgres;\n"+read('civil-disabled-bootstrap.sql'));
