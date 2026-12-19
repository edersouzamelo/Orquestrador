begin;
do $$
declare u uuid; s bigint; old_s bigint; r jsonb; obj jsonb; pid text; req uuid; prior bigint; denied boolean:=false;
begin
 -- Test with owner identity inside one rolled-back SQL transaction. Never expose the UUID.
 select au.id into strict u from auth.users au join orquestrador.proprietario p on lower(au.email)=p.email
  where au.email_confirmed_at is not null and au.deleted_at is null and (au.banned_until is null or au.banned_until<now()) and not au.is_anonymous limit 1;
 perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
 begin perform public.orq_gateway_demo('{"action":"view"}'); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'unauthorized access not denied';end if;
 perform set_config('request.jwt.claim.sub',u::text,true);
 r:=public.orq_gateway_demo('{"action":"view"}');s:=(r->'state'->>'session')::bigint;
 r:=public.orq_gateway_demo(jsonb_build_object('action','reset','session',s));s:=(r->'state'->>'session')::bigint;
 if (r->'state'->'wallets'->'anthropic'->>'balanceMicros')::bigint<>15000000 then raise exception 'initial fake balance';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','run','session',s,'requestId',gen_random_uuid(),'scenario','normal'));
 if r->'result'->>'code'<>'PAUSED' then raise exception 'initial selection gate';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','select','session',s,'choice',jsonb_build_object('mode','auto')));
 if r->'result'->>'code'<>'AWAITING_APPROVAL' or r->'state'->'pending'->'to'->>'provider'<>'anthropic' then raise exception 'automatic ranking';end if;
 pid:=r->'state'->'pending'->>'id';
 r:=public.orq_gateway_demo(jsonb_build_object('action','decide','session',s,'proposalId',pid,'decision',null));
 if r->'result'->>'code'<>'INVALID_APPROVAL' then raise exception 'null approval rejected';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','decide','session',s,'proposalId',pid,'decision','approve'));
 if r->'result'->>'code'<>'READY' then raise exception 'approval';end if;
 req:=gen_random_uuid();
 r:=public.orq_gateway_demo(jsonb_build_object('action','run','session',s,'requestId',req,'scenario','normal'));
 if r->'result'->>'code'<>'OK' or (r->'state'->'budget'->>'spentMicros')::bigint<>658 or (r->'state'->'budget'->>'heldMicros')::bigint<>0 then raise exception 'reservation settlement: %',r->'state'->'budget';end if;
 prior:=(r->'state'->'budget'->>'spentMicros')::bigint;
 r:=public.orq_gateway_demo(jsonb_build_object('action','run','session',s,'requestId',req,'scenario','normal'));
 if r->'result'->>'code'<>'DUPLICATE_REQUEST' or (r->'state'->'budget'->>'spentMicros')::bigint<>prior then raise exception 'idempotence';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','run','session',s,'requestId',gen_random_uuid(),'scenario','credit'));
 if r->'result'->>'code'<>'INSUFFICIENT_BALANCE' or r->'state'->'pending'->'to'->>'provider'<>'openai' or (r->'state'->'transportCalls'->>'openai')::bigint<>0 then raise exception 'credit routing';end if;
 pid:=r->'state'->'pending'->>'id';
 r:=public.orq_gateway_demo(jsonb_build_object('action','decide','session',s,'proposalId',pid,'decision','deny'));
 if r->'result'->>'code'<>'PAUSED' then raise exception 'deny';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','select','session',s,'choice',jsonb_build_object('mode','manual','model','gpt-6.2-sol')));
 pid:=r->'state'->'pending'->>'id';
 r:=public.orq_gateway_demo(jsonb_build_object('action','decide','session',s,'proposalId',pid,'decision','approve'));
 if r->'state'->'active'->>'model'<>'gpt-6.2-sol' then raise exception 'manual choice';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','run','session',s,'requestId',gen_random_uuid(),'scenario','normal'));
 if r->'result'->>'code'<>'OK' then raise exception 'manual run';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','run','session',s,'requestId',gen_random_uuid(),'scenario','uncertain'));
 if r->'result'->>'code'<>'BILLING_UNCERTAIN' or (r->'state'->'budget'->>'heldMicros')::bigint<>32000 or not (r->'state'->>'uncertain')::boolean then raise exception 'uncertain hold';end if;
 r:=public.orq_gateway_demo('{"action":"view"}');
 if not (r->'state'->>'uncertain')::boolean or (r->'state'->'budget'->>'heldMicros')::bigint<>32000 then raise exception 'persisted hold';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','select','session',s,'choice',jsonb_build_object('mode','auto')));
 if r->'result'->>'code'<>'RECONCILIATION_REQUIRED' then raise exception 'global block';end if;
 old_s:=s;
 r:=public.orq_gateway_demo(jsonb_build_object('action','reset','session',s));s:=(r->'state'->>'session')::bigint;
 if s<>old_s+1 or exists(select 1 from orquestrador.gateway_demo_attempt where user_id=u and generation=old_s and status='held') is false then raise exception 'reset preserves historical ledger';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','select','session',old_s,'choice',jsonb_build_object('mode','auto')));
 if r->'result'->>'code'<>'STALE_SESSION' then raise exception 'stale generation';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','select','session',s,'choice',jsonb_build_object('mode','auto')));
 pid:=r->'state'->'pending'->>'id';
 update orquestrador.gateway_demo_state set pending=jsonb_set(pending,'{expiresAt}','0'::jsonb) where user_id=u;
 r:=public.orq_gateway_demo(jsonb_build_object('action','decide','session',s,'proposalId',pid,'decision','approve'));
 if r->'result'->>'code'<>'APPROVAL_EXPIRED' then raise exception 'expired approval';end if;
 -- Exhaustion with no eligible candidate and budget ceiling, no dispatch.
 update orquestrador.gateway_demo_wallet set balance=0,spent=0,held=0 where user_id=u;
 r:=public.orq_gateway_demo(jsonb_build_object('action','select','session',s,'choice',jsonb_build_object('mode','auto')));
 if r->'result'->>'code'<>'NO_ELIGIBLE_MODEL' or (r->'state'->'transportCalls'->>'anthropic')::bigint<>0 then raise exception 'all empty';end if;
 r:=public.orq_gateway_demo(jsonb_build_object('action','reset','session',s));s:=(r->'state'->>'session')::bigint;
 update orquestrador.gateway_demo_state set spent=48401 where user_id=u;
 r:=public.orq_gateway_demo(jsonb_build_object('action','select','session',s,'choice',jsonb_build_object('mode','auto')));
 if r->'result'->>'code'<>'NO_ELIGIBLE_MODEL' then raise exception 'global budget boundary';end if;
 -- No direct table privilege or private helper access for either web role.
 if has_table_privilege('authenticated','orquestrador.gateway_demo_wallet','UPDATE') or
  has_table_privilege('anon','orquestrador.gateway_demo_state','SELECT') or
  has_function_privilege('anon','public.orq_gateway_demo(jsonb)','EXECUTE') or
  not has_function_privilege('authenticated','public.orq_gateway_demo(jsonb)','EXECUTE') or
  has_function_privilege('authenticated','orquestrador.gateway_demo_action(uuid,jsonb)','EXECUTE') then
  raise exception 'privilege check';
 end if;
 raise notice 'Gateway demo: authorization, ranking, approval, settlement, idempotence, switching, uncertainty, persistence, reset, expiration and grants OK.';
end $$;
rollback;
select 'all assertions passed and test changes rolled back' as result;
