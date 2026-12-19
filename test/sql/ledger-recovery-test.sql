-- Synthetic recovery assertions; same rollback-only transaction as draft.
do $$
declare op uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); pr uuid:=gen_random_uuid(); a uuid; req uuid; a2 uuid; req2 uuid;
 exe uuid:=gen_random_uuid(); t timestamptz:=clock_timestamp(); h text:=repeat('b',64); status jsonb;
begin
 insert into orq_billing_draft.operator values(op,true,false,10000,10000,10000,10000,10000);
 insert into orq_billing_draft.price values(pr,'openai','gpt-6-luna',100000,500000,t-interval '1 min',t+interval '1 hour','TEST fixture',true);
 insert into orq_billing_draft.wallet values(w,op,'openai','TEST',10000,100,t-interval '1 min',t+interval '1 hour','TEST fixture',true,false);
 a:=gen_random_uuid();req:=gen_random_uuid();
 insert into orq_billing_draft.approval values(a,op,req,w,pr,'P','I',exe,h,8000,1600,true,1600,t,t+interval '5 min',false);
 if orq_billing_draft.reserve_prepared(op,a,req,h,'openai','gpt-6-luna',8000,1600)<>'RESERVED' then raise exception 'first reserve'; end if;
 if orq_billing_draft.recover_abandoned(op,req)<>'RESERVATION_ACTIVE' then raise exception 'no premature reclaim'; end if;
 -- Test-only backdating to avoid a five-minute wait. Recovery itself has no
 -- time override and does not trust caller time.
 update orq_billing_draft.approval set approved_at=t-interval '6 min',expires_at=t-interval '1 min' where id=a;
 if orq_billing_draft.recover_abandoned(op,req)<>'CANCELLED_EXPIRED' then raise exception 'expired unclaimed reserve'; end if;
 if orq_billing_draft.recover_abandoned(op,req)<>'ALREADY_TERMINAL' then raise exception 'terminal recovery'; end if;
 if (select array_agg(state order by id) from orq_billing_draft.attempt_event where operator_id=op and request_id=req) is distinct from array['reserved','cancelled'] then raise exception 'cancel events'; end if;
 a:=gen_random_uuid();req:=gen_random_uuid();
 insert into orq_billing_draft.approval values(a,op,req,w,pr,'P','I',exe,h,8000,1600,true,1600,t,t+interval '5 min',false);
 if orq_billing_draft.reserve_prepared(op,a,req,h,'openai','gpt-6-luna',8000,1600)<>'RESERVED' then raise exception 'second reserve'; end if;
 if orq_billing_draft.claim_prepared(op,a,req,h,'openai','gpt-6-luna',8000,1600)<>'CLAIMED' then raise exception 'claim'; end if;
 if orq_billing_draft.recover_abandoned(op,req)<>'DISPATCH_ACTIVE' then raise exception 'no premature hold'; end if;
 if orq_billing_draft.inspect_attempt(gen_random_uuid(),req) is not null then raise exception 'wrong operator disclosure'; end if;
 update orq_billing_draft.attempt set dispatched_at=t-interval '61 seconds' where operator_id=op and request_id=req;
 if orq_billing_draft.recover_abandoned(op,req)<>'HELD_ABANDONED' then raise exception 'abandoned dispatch'; end if;
 status:=orq_billing_draft.inspect_attempt(op,req);
 if status->>'state' is distinct from 'held' or status->>'outcomeCode' is distinct from 'INTERRUPTED' or (status->>'reservedMicros')::bigint<>1600 or status->>'actualMicros' is not null or not (status->>'paused')::boolean then raise exception 'held accounting'; end if;
 if (select array_agg(state order by id) from orq_billing_draft.attempt_event where operator_id=op and request_id=req) is distinct from array['reserved','dispatched','held'] then raise exception 'held events'; end if;
 if orq_billing_draft.cancel_reserved(op,req)<>'NO_CANCELLATION' then raise exception 'must not release unknown charge'; end if;
 if orq_billing_draft.finish_simulated(op,a,req,h,1,1,true,'OK',repeat('c',64))<>'NO_SETTLEMENT' then raise exception 'late result not silently accepted'; end if;
 a2:=gen_random_uuid();req2:=gen_random_uuid();
 insert into orq_billing_draft.approval values(a2,op,req2,w,pr,'P','I',exe,h,8000,1600,true,1600,t,t+interval '5 min',false);
 if orq_billing_draft.reserve_prepared(op,a2,req2,h,'openai','gpt-6-luna',8000,1600)<>'DISABLED_OR_PAUSED' then raise exception 'blocked after restart'; end if;
 if orq_billing_draft.reconcile(op,req,500,'TEST reconciliation')<>'RECONCILED_PAUSED' then raise exception 'verified reconciliation'; end if;
 if (select array_agg(state order by id) from orq_billing_draft.attempt_event where operator_id=op and request_id=req) is distinct from array['reserved','dispatched','held','settled'] then raise exception 'reconciled events'; end if;
 if not (select paused from orq_billing_draft.operator where id=op) then raise exception 'review must remain required'; end if;
 if has_table_privilege('anon','orq_billing_draft.attempt_event','select') or has_table_privilege('authenticated','orq_billing_draft.attempt_event','select') then raise exception 'event disclosure'; end if;
 if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname='orq_billing_draft' and p.proname in ('finish_simulated','inspect_attempt','recover_abandoned') and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))) then raise exception 'recovery functions exposed'; end if;
end$$;
select 'PASS: recovery, retained abandoned charge, history, operator isolation and privileges' as result;
