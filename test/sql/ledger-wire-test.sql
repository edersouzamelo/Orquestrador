-- Synthetic unsigned body digests, verified in provider-contract.test.js.
-- Run only in the same rollback-only transaction as ledger-draft.sql.
do $$
declare op uuid:=gen_random_uuid(); w uuid; pr uuid; a uuid; req uuid;
 exe uuid:=gen_random_uuid(); t timestamptz:=clock_timestamp(); f record;
begin
 insert into orq_billing_draft.operator values(op,true,false,10000,10000,10000,10000,10000);
 for f in select * from (values
 ('openai','gpt-6-luna','beb08cb809e41001ca50608815ffba6b272e942f8f999c40562fa1a9251ce0fc'),
 ('anthropic','claude-haiku-5-5','203b4ea049ccb7903e76885e979655c728aa33e509d60ba9ab8d4f374306c048')
 ) as fixtures(provider,model,hash) loop
  w:=gen_random_uuid(); pr:=gen_random_uuid(); a:=gen_random_uuid(); req:=gen_random_uuid();
  insert into orq_billing_draft.price values(pr,f.provider,f.model,100000,500000,t-interval '1 min',t+interval '1 hour','TEST fixture',true);
  insert into orq_billing_draft.wallet values(w,op,f.provider,'TEST',10000,100,t-interval '1 min',t+interval '1 hour','TEST fixture',true,false);
  insert into orq_billing_draft.approval values(a,op,req,w,pr,'P','I',exe,f.hash,8000,1600,true,1600,t,t+interval '5 min',false);
  if orq_billing_draft.reserve_prepared(op,a,req,f.hash,'other',f.model,8000,1600)<>'PREPARED_REQUEST_MISMATCH' then raise exception 'provider'; end if;
  if orq_billing_draft.reserve_prepared(op,a,req,f.hash,f.provider,'other',8000,1600)<>'PREPARED_REQUEST_MISMATCH' then raise exception 'model'; end if;
  if orq_billing_draft.reserve_prepared(op,a,req,repeat('a',64),f.provider,f.model,8000,1600)<>'PREPARED_REQUEST_MISMATCH' then raise exception 'digest'; end if;
  if orq_billing_draft.reserve_prepared(op,a,gen_random_uuid(),f.hash,f.provider,f.model,8000,1600)<>'PREPARED_REQUEST_MISMATCH' then raise exception 'request id'; end if;
  if orq_billing_draft.reserve_prepared(op,a,req,f.hash,f.provider,f.model,7999,1600)<>'PREPARED_REQUEST_MISMATCH' then raise exception 'input bound'; end if;
  if orq_billing_draft.reserve_prepared(op,a,req,f.hash,f.provider,f.model,8000,null)<>'PREPARED_REQUEST_MISMATCH' then raise exception 'null bound'; end if;
  if exists(select 1 from orq_billing_draft.attempt where operator_id=op and request_id=req) then raise exception 'reservation on rejected request'; end if;
  if orq_billing_draft.reserve_prepared(op,a,req,f.hash,f.provider,f.model,8000,1600)<>'RESERVED' then raise exception 'wire reserve'; end if;
  if orq_billing_draft.reserve_prepared(op,a,req,f.hash,f.provider,f.model,8000,1600)<>'DUPLICATE' then raise exception 'duplicate reserve'; end if;
  if orq_billing_draft.claim_prepared(op,gen_random_uuid(),req,f.hash,f.provider,f.model,8000,1600)<>'PREPARED_REQUEST_MISMATCH' then raise exception 'approval'; end if;
  if orq_billing_draft.claim_prepared(op,a,req,f.hash,'other',f.model,8000,1600)<>'PREPARED_REQUEST_MISMATCH' then raise exception 'claim provider'; end if;
  if orq_billing_draft.claim_prepared(op,a,req,repeat('a',64),f.provider,f.model,8000,1600)<>'PREPARED_REQUEST_MISMATCH' then raise exception 'claim digest'; end if;
  if orq_billing_draft.claim_prepared(op,a,req,f.hash,f.provider,f.model,8000,1599)<>'PREPARED_REQUEST_MISMATCH' then raise exception 'claim bound'; end if;
  if (select state from orq_billing_draft.attempt where operator_id=op and request_id=req)<>'reserved' then raise exception 'dispatch on rejected claim'; end if;
  if orq_billing_draft.claim_prepared(op,a,req,f.hash,f.provider,f.model,8000,1600)<>'CLAIMED' then raise exception 'wire claim'; end if;
  if orq_billing_draft.claim_prepared(op,a,req,f.hash,f.provider,f.model,8000,1600)<>'NO_CLAIM' then raise exception 'duplicate claim'; end if;
  if orq_billing_draft.settle(op,req,1975,921,true)<>'SETTLED' then raise exception 'wire settle'; end if;
  if (select actual from orq_billing_draft.attempt where operator_id=op and request_id=req)<>658 then raise exception 'wire charge'; end if;
 end loop;
 if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname='orq_billing_draft' and p.proname in ('claim_prepared','reserve_prepared') and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))) then raise exception 'wire functions exposed'; end if;
end$$;
select 'PASS: unsigned wire digest, approval and exact reservation/claim binding, both providers' as result;
