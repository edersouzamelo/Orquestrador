-- EDE-389: isolated, synthetic gateway ledger. No paid transport.
-- Additive migration only; never modify existing application tables.
create table orquestrador.gateway_demo_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  generation bigint not null default 1 check(generation>0),
  active_model text,
  policy jsonb,
  pending jsonb,
  paused boolean not null default false,
  uncertain boolean not null default false,
  spent bigint not null default 0 check(spent>=0),
  held bigint not null default 0 check(held>=0),
  check(spent+held<=50000),
  check(active_model is null or active_model in ('claude-haiku-5-5','claude-sonnet-5-5','gpt-6-luna','gpt-6.2-sol'))
);
create table orquestrador.gateway_demo_wallet (
  user_id uuid not null references orquestrador.gateway_demo_state(user_id) on delete cascade,
  provider text not null check(provider in ('anthropic','openai')),
  balance bigint not null check(balance between 0 and 15000000),
  spent bigint not null default 0 check(spent>=0),
  held bigint not null default 0 check(held>=0),
  observed_at timestamptz not null,
  expires_at timestamptz not null,
  blocked boolean not null default false,
  primary key(user_id,provider),
  check(spent+held<=balance)
);
create table orquestrador.gateway_demo_event (
  id bigint generated always as identity primary key,
  user_id uuid not null references orquestrador.gateway_demo_state(user_id) on delete cascade,
  generation bigint not null,
  observed_at timestamptz not null default clock_timestamp(),
  event text not null,
  data jsonb not null default '{}'::jsonb
);
create index gateway_demo_event_recent on orquestrador.gateway_demo_event(user_id,generation,id desc);
create table orquestrador.gateway_demo_attempt (
  user_id uuid not null references orquestrador.gateway_demo_state(user_id) on delete cascade,
  generation bigint not null,
  request_id uuid not null,
  observed_at timestamptz not null default clock_timestamp(),
  model text not null,
  provider text not null check(provider in ('anthropic','openai')),
  reserve bigint not null check(reserve>0),
  charge bigint check(charge>=0 and charge<=reserve),
  status text not null check(status in ('reserved','settled','held')),
  code text,
  primary key(user_id,generation,request_id)
);
alter table orquestrador.gateway_demo_state enable row level security;
alter table orquestrador.gateway_demo_wallet enable row level security;
alter table orquestrador.gateway_demo_event enable row level security;
alter table orquestrador.gateway_demo_attempt enable row level security;
revoke all on orquestrador.gateway_demo_state,orquestrador.gateway_demo_wallet,orquestrador.gateway_demo_event,orquestrador.gateway_demo_attempt from public,anon,authenticated;
revoke all on sequence orquestrador.gateway_demo_event_id_seq from public,anon,authenticated;

-- Private helpers. Fixed catalog and prices are explicitly fictional.
create function orquestrador.gateway_demo_catalog()
returns table(provider text,model text,input_rate bigint,output_rate bigint,reserve bigint,charge bigint,ord integer)
language sql immutable security invoker set search_path='' as $$
 select v.provider,v.model,v.ir,v.orr,
 ((v.ir*8000+v.orr*1600+999999)/1000000)::bigint,
 ((v.ir*1975+v.orr*921+999999)/1000000)::bigint,v.ord
 from (values
 ('anthropic','claude-haiku-5-5',100000::bigint,500000::bigint,1),
 ('anthropic','claude-sonnet-5-5',2000000::bigint,10000000::bigint,2),
 ('openai','gpt-6-luna',100000::bigint,500000::bigint,3),
 ('openai','gpt-6.2-sol',2000000::bigint,10000000::bigint,4)
 ) v(provider,model,ir,orr,ord);
$$;
create function orquestrador.gateway_demo_pick(p_user uuid,p_choice jsonb,p_now timestamptz)
returns text language sql stable security invoker set search_path='' as $$
 select c.model
 from orquestrador.gateway_demo_catalog() c
 join orquestrador.gateway_demo_wallet w on w.user_id=p_user and w.provider=c.provider
 join orquestrador.gateway_demo_state s on s.user_id=p_user
 where not w.blocked and w.expires_at>p_now and w.observed_at>=p_now-interval '24 hours'
 and w.balance-w.spent-w.held>=c.reserve and 50000-s.spent-s.held>=c.reserve
 and (p_choice->>'mode'='auto' or (p_choice->>'mode'='manual' and c.model=p_choice->>'model'))
 order by w.balance-w.spent-w.held desc,(c.model=s.active_model) desc nulls last,c.ord
 limit 1;
$$;
create function orquestrador.gateway_demo_log(p_user uuid,p_generation bigint,p_event text,p_data jsonb default '{}'::jsonb)
returns void language sql volatile security invoker set search_path='' as $$
 insert into orquestrador.gateway_demo_event(user_id,generation,event,data)
 values(p_user,p_generation,p_event,p_data);
$$;
create function orquestrador.gateway_demo_identity(p_model text)
returns jsonb language sql immutable security invoker set search_path='' as $$
 select jsonb_build_object('provider',provider,'model',model)
 from orquestrador.gateway_demo_catalog() where model=p_model;
$$;
create function orquestrador.gateway_demo_view(p_user uuid,p_now timestamptz)
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
   'mode','simulation','session',s.generation,'active',orquestrador.gateway_demo_identity(s.active_model),
   'policy',s.policy,'pending',s.pending,'paused',s.paused,'uncertain',s.uncertain,'inFlight',false,
   'wallets',(select jsonb_object_agg(w.provider,jsonb_build_object(
     'balanceMicros',w.balance,'spentMicros',w.spent,'heldMicros',w.held,'availableMicros',w.balance-w.spent-w.held,
     'observedAt',floor(extract(epoch from w.observed_at)*1000)::bigint,
     'expiresAt',floor(extract(epoch from w.expires_at)*1000)::bigint,
     'state',case when w.blocked then 'blocked' when w.expires_at<=p_now then 'expired'
       when w.observed_at<p_now-interval '24 hours' then 'stale' else 'estimated' end))
    from orquestrador.gateway_demo_wallet w where w.user_id=p_user),
   'budget',jsonb_build_object('limitMicros',50000,'spentMicros',s.spent,'heldMicros',s.held),
   'models',(select jsonb_agg(jsonb_build_object('provider',provider,'model',model,'inputRate',input_rate,'outputRate',output_rate,'maxCostMicros',reserve) order by ord)
    from orquestrador.gateway_demo_catalog()),
   'transportCalls',jsonb_build_object(
    'anthropic',(select count(*) from orquestrador.gateway_demo_attempt where user_id=p_user and generation=s.generation and provider='anthropic'),
    'openai',(select count(*) from orquestrador.gateway_demo_attempt where user_id=p_user and generation=s.generation and provider='openai')),
   'audit',(select coalesce(jsonb_agg(x.data||jsonb_build_object('event',x.event,'at',floor(extract(epoch from x.observed_at)*1000)::bigint) order by x.id),'[]'::jsonb)
      from (select id,event,data,observed_at from orquestrador.gateway_demo_event
      where user_id=p_user and generation=s.generation order by id desc limit 30) x),
   'cost',jsonb_build_object('currency','USD','amount',0,'kind','simulated-zero'))
 from orquestrador.gateway_demo_state s where s.user_id=p_user;
$$;
create function orquestrador.gateway_demo_propose(p_user uuid,p_choice jsonb,p_now timestamptz,p_reason text)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare s orquestrador.gateway_demo_state%rowtype; target text; c record; w orquestrador.gateway_demo_wallet%rowtype;
 proposal jsonb; suggestion text;
begin
 select * into strict s from orquestrador.gateway_demo_state where user_id=p_user;
 target:=orquestrador.gateway_demo_pick(p_user,p_choice,p_now);
 if target is null then
   update orquestrador.gateway_demo_state set pending=null,paused=true where user_id=p_user;
   perform orquestrador.gateway_demo_log(p_user,s.generation,'no-eligible-model',jsonb_build_object('reason',p_reason));
   if p_choice->>'mode'='manual' then suggestion:=orquestrador.gateway_demo_pick(p_user,'{"mode":"auto"}'::jsonb,p_now); end if;
   return jsonb_build_object('ok',false,'code','NO_ELIGIBLE_MODEL','suggestion',orquestrador.gateway_demo_identity(suggestion));
 end if;
 if target=s.active_model then
   update orquestrador.gateway_demo_state set policy=p_choice,pending=null,paused=false where user_id=p_user;
   perform orquestrador.gateway_demo_log(p_user,s.generation,'selection-unchanged',jsonb_build_object('model',target));
   return jsonb_build_object('ok',true,'code','READY','selection',orquestrador.gateway_demo_identity(target));
 end if;
 select * into strict c from orquestrador.gateway_demo_catalog() where model=target;
 select * into strict w from orquestrador.gateway_demo_wallet where user_id=p_user and provider=c.provider;
 proposal:=jsonb_build_object('id',pg_catalog.gen_random_uuid(),'issuedAt',floor(extract(epoch from p_now)*1000)::bigint,
  'expiresAt',floor(extract(epoch from p_now+interval '5 minutes')*1000)::bigint,
  'from',orquestrador.gateway_demo_identity(s.active_model),'to',orquestrador.gateway_demo_identity(target),
  'choice',p_choice,'reason',p_reason,'maxCostMicros',c.reserve,'availableMicros',w.balance-w.spent-w.held);
 update orquestrador.gateway_demo_state set pending=proposal,paused=true where user_id=p_user;
 perform orquestrador.gateway_demo_log(p_user,s.generation,'approval-requested',proposal);
 return jsonb_build_object('ok',false,'code','AWAITING_APPROVAL','proposal',proposal);
end $$;

-- Private implementation: serialized per operator using SELECT FOR UPDATE.
-- No caller-supplied balance, price, cost, identity, authorization or output.
create function orquestrador.gateway_demo_action(p_user uuid,p_payload jsonb)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare s orquestrador.gateway_demo_state%rowtype; c record; choice jsonb; target text; v_now timestamptz;
 v_action text; v_scenario text; v_request uuid; v_result jsonb; v_code text; v_charge bigint; v_next jsonb;
 p jsonb; p_id text; v_count bigint;
begin
 if p_user is null or jsonb_typeof(p_payload) is distinct from 'object' or length(p_payload::text)>4096 then
   raise exception 'invalid request' using errcode='22023';
 end if;
 v_now:=clock_timestamp();
 insert into orquestrador.gateway_demo_state(user_id) values(p_user) on conflict do nothing;
 select * into strict s from orquestrador.gateway_demo_state where user_id=p_user for update;
 -- Recompute timestamp after waiting for another transaction.
 v_now:=clock_timestamp();
 insert into orquestrador.gateway_demo_wallet(user_id,provider,balance,observed_at,expires_at)
 values(p_user,'anthropic',15000000,v_now,v_now+interval '24 hours'),(p_user,'openai',5000000,v_now,v_now+interval '24 hours')
 on conflict do nothing;
 v_action:=p_payload->>'action';
 if v_action='view' and p_payload=jsonb_build_object('action','view') then
   v_result:=jsonb_build_object('ok',true,'code','READY');
 elsif jsonb_typeof(p_payload->'session') is distinct from 'number' or p_payload->>'session'<>s.generation::text then
   v_result:=jsonb_build_object('ok',false,'code','STALE_SESSION');
 elsif v_action='reset' and p_payload=jsonb_build_object('action','reset','session',s.generation) then
   -- Reset only the new fictional generation. Previous immutable attempts/events survive.
   update orquestrador.gateway_demo_state set generation=generation+1,active_model=null,policy=null,pending=null,
     paused=false,uncertain=false,spent=0,held=0 where user_id=p_user;
   update orquestrador.gateway_demo_wallet set balance=case provider when 'anthropic' then 15000000 else 5000000 end,
     spent=0,held=0,blocked=false,observed_at=v_now,expires_at=v_now+interval '24 hours' where user_id=p_user;
   perform orquestrador.gateway_demo_log(p_user,s.generation+1,'reset','{}'::jsonb);
   v_result:=jsonb_build_object('ok',true,'code','RESET');
 elsif s.uncertain then v_result:=jsonb_build_object('ok',false,'code','RECONCILIATION_REQUIRED');
 elsif v_action='select' then
   choice:=p_payload->'choice';
   if p_payload<>jsonb_build_object('action','select','session',s.generation,'choice',choice) or choice is null
      or not coalesce((choice='{"mode":"auto"}'::jsonb or
      (choice=jsonb_build_object('mode','manual','model',choice->>'model') and exists(select 1 from orquestrador.gateway_demo_catalog() where model=choice->>'model'))),false) then
      v_result:=jsonb_build_object('ok',false,'code','INVALID_SELECTION');
   else
      v_result:=orquestrador.gateway_demo_propose(p_user,choice,v_now,case when s.active_model is null then 'initial-selection' else 'selection-change' end);
   end if;
 elsif v_action='decide' then
   p:=s.pending;p_id:=p_payload->>'proposalId';
   if p is null or p_id is distinct from p->>'id' or coalesce(p_payload->>'decision','') not in ('approve','deny')
     or p_payload<>jsonb_build_object('action','decide','session',s.generation,'proposalId',p_id,'decision',p_payload->>'decision') then
     v_result:=jsonb_build_object('ok',false,'code','INVALID_APPROVAL');
   else
     update orquestrador.gateway_demo_state set pending=null,paused=true where user_id=p_user;
     if (p->>'expiresAt')::bigint<=floor(extract(epoch from v_now)*1000)::bigint then
       perform orquestrador.gateway_demo_log(p_user,s.generation,'approval-expired',jsonb_build_object('id',p_id));
       v_result:=jsonb_build_object('ok',false,'code','APPROVAL_EXPIRED');
     elsif p_payload->>'decision'='deny' then
       perform orquestrador.gateway_demo_log(p_user,s.generation,'approval-denied',jsonb_build_object('id',p_id));
       v_result:=jsonb_build_object('ok',false,'code','PAUSED');
     else
       target:=orquestrador.gateway_demo_pick(p_user,p->'choice',v_now);
       if target is distinct from (p->'to'->>'model') then
         perform orquestrador.gateway_demo_log(p_user,s.generation,'approval-stale',jsonb_build_object('id',p_id));
         v_result:=jsonb_build_object('ok',false,'code','PROPOSAL_STALE');
       else
         update orquestrador.gateway_demo_state set active_model=target,policy=p->'choice',paused=false where user_id=p_user;
         perform orquestrador.gateway_demo_log(p_user,s.generation,'approval-granted',jsonb_build_object('id',p_id,'from',p->'from','to',p->'to'));
         v_result:=jsonb_build_object('ok',true,'code','READY','selection',p->'to');
       end if;
     end if;
   end if;
 elsif v_action='deplete' and p_payload=jsonb_build_object('action','deplete','session',s.generation) and s.active_model is not null and not s.paused and s.pending is null then
   select * into strict c from orquestrador.gateway_demo_catalog() where model=s.active_model;
   update orquestrador.gateway_demo_wallet set balance=0,spent=0,held=0,blocked=false,observed_at=v_now,expires_at=v_now+interval '24 hours' where user_id=p_user and provider=c.provider;
   perform orquestrador.gateway_demo_log(p_user,s.generation,'wallet-refreshed',jsonb_build_object('provider',c.provider));
   v_result:=orquestrador.gateway_demo_propose(p_user,'{"mode":"auto"}'::jsonb,v_now,'balance-or-eligibility-change');
 elsif v_action='run' then
   v_scenario:=p_payload->>'scenario';
   if v_scenario is null or v_scenario not in ('normal','credit','rate','uncertain')
     or coalesce(p_payload->>'requestId','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
     or p_payload<>jsonb_build_object('action','run','session',s.generation,'scenario',v_scenario,'requestId',p_payload->>'requestId') then
      v_result:=jsonb_build_object('ok',false,'code','INVALID_REQUEST');
   else
    v_request:=(p_payload->>'requestId')::uuid;
    select count(*) into v_count from orquestrador.gateway_demo_attempt where user_id=p_user and generation=s.generation;
    if exists(select 1 from orquestrador.gateway_demo_attempt where user_id=p_user and generation=s.generation and request_id=v_request) then
      v_result:=jsonb_build_object('ok',false,'code','DUPLICATE_REQUEST');
    elsif v_count>=1000 then v_result:=jsonb_build_object('ok',false,'code','SIMULATION_ATTEMPT_LIMIT');
    elsif s.pending is not null then
      if (s.pending->>'expiresAt')::bigint<=floor(extract(epoch from v_now)*1000)::bigint then
        update orquestrador.gateway_demo_state set pending=null,paused=true where user_id=p_user;
        v_result:=jsonb_build_object('ok',false,'code','APPROVAL_EXPIRED');
      else v_result:=jsonb_build_object('ok',false,'code','AWAITING_APPROVAL','proposal',s.pending);end if;
    elsif s.paused or s.active_model is null or s.policy is null then v_result:=jsonb_build_object('ok',false,'code','PAUSED');
    else
      target:=orquestrador.gateway_demo_pick(p_user,s.policy,v_now);
      if target is distinct from s.active_model then
        v_result:=orquestrador.gateway_demo_propose(p_user,s.policy,v_now,'balance-or-eligibility-change');
      else
        select * into strict c from orquestrador.gateway_demo_catalog() where model=target;
        -- Authoritative reservation and idempotence BEFORE synthetic result.
        update orquestrador.gateway_demo_state set held=held+c.reserve where user_id=p_user;
        update orquestrador.gateway_demo_wallet set held=held+c.reserve where user_id=p_user and provider=c.provider;
        insert into orquestrador.gateway_demo_attempt(user_id,generation,request_id,model,provider,reserve,status)
          values(p_user,s.generation,v_request,target,c.provider,c.reserve,'reserved');
        perform orquestrador.gateway_demo_log(p_user,s.generation,'reserved',jsonb_build_object('provider',c.provider,'model',target,'reserveMicros',c.reserve,'requestId',v_request));
        v_code:=case v_scenario when 'normal' then 'OK' when 'credit' then 'INSUFFICIENT_BALANCE' when 'rate' then 'RATE_LIMITED' else 'BILLING_UNCERTAIN' end;
        if v_scenario='uncertain' then
          update orquestrador.gateway_demo_state set uncertain=true,paused=true where user_id=p_user;
          update orquestrador.gateway_demo_attempt set status='held',code=v_code where user_id=p_user and generation=s.generation and request_id=v_request;
          perform orquestrador.gateway_demo_log(p_user,s.generation,'reservation-held',jsonb_build_object('provider',c.provider,'reserveMicros',c.reserve,'code',v_code,'requestId',v_request));
        else
          v_charge:=case when v_scenario='normal' then c.charge else 0 end;
          update orquestrador.gateway_demo_state set held=held-c.reserve,spent=spent+v_charge,paused=(v_scenario<>'normal') where user_id=p_user;
          update orquestrador.gateway_demo_wallet set held=held-c.reserve,spent=spent+v_charge,blocked=(v_scenario='credit') where user_id=p_user and provider=c.provider;
          update orquestrador.gateway_demo_attempt set status='settled',charge=v_charge,code=v_code where user_id=p_user and generation=s.generation and request_id=v_request;
          perform orquestrador.gateway_demo_log(p_user,s.generation,'settled',jsonb_build_object('provider',c.provider,'simulatedMicros',v_charge,'code',v_code,'requestId',v_request));
          if v_scenario='credit' then v_next:=orquestrador.gateway_demo_propose(p_user,'{"mode":"auto"}'::jsonb,v_now,'provider-reported-insufficient-balance');end if;
        end if;
        v_result:=jsonb_build_object('ok',v_scenario='normal','code',v_code,'provider',c.provider,'model',target,'switchProposal',v_next->'proposal',
          'financial',jsonb_build_object('reservedMicros',c.reserve,'simulatedChargeMicros',v_charge,'heldMicros',case when v_scenario='uncertain' then c.reserve else 0 end,'kind','fictional-ledger'));
      end if;
    end if;
   end if;
 else v_result:=jsonb_build_object('ok',false,'code','INVALID_REQUEST');
 end if;
 return jsonb_build_object('result',v_result||jsonb_build_object('mode','simulation','cost',jsonb_build_object('currency','USD','amount',0,'kind','simulated-zero')),
   'state',orquestrador.gateway_demo_view(p_user,clock_timestamp()));
end $$;

revoke all on function orquestrador.gateway_demo_catalog(),orquestrador.gateway_demo_pick(uuid,jsonb,timestamptz),
 orquestrador.gateway_demo_log(uuid,bigint,text,jsonb),orquestrador.gateway_demo_identity(text),
 orquestrador.gateway_demo_view(uuid,timestamptz),orquestrador.gateway_demo_propose(uuid,jsonb,timestamptz,text),
 orquestrador.gateway_demo_action(uuid,jsonb) from public,anon,authenticated;

-- Existing authorization pattern, fixed search path, no direct access to private schema.
create function public.orq_gateway_demo(payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare caller uuid;
begin
 caller:=auth.uid();
 if caller is null or not public.orquestrador_autorizado() then raise insufficient_privilege; end if;
 return orquestrador.gateway_demo_action(caller,payload);
end $$;
revoke all on function public.orq_gateway_demo(jsonb) from public,anon,authenticated;
grant execute on function public.orq_gateway_demo(jsonb) to authenticated;
