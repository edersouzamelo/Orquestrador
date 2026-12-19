-- EDE-389 draft, NOT a production migration. No REST/RPC exposure or transport.
-- Run only in a disposable database or in the provided rollback-only test.
create schema orq_billing_draft;
revoke all on schema orq_billing_draft from public,anon,authenticated;

create table orq_billing_draft.operator (
 id uuid primary key,
 enabled boolean not null default false,
 paused boolean not null default true,
 -- All required, USD micros. Zero is a hard stop.
 day_cap bigint not null default 0 check(day_cap between 0 and 1000000000),
 month_cap bigint not null default 0 check(month_cap between 0 and 1000000000),
 project_cap bigint not null default 0 check(project_cap between 0 and 1000000000),
 issue_cap bigint not null default 0 check(issue_cap between 0 and 1000000000),
 execution_cap bigint not null default 0 check(execution_cap between 0 and 1000000000)
);
create table orq_billing_draft.price (
 id uuid primary key, provider text not null check(provider in ('openai','anthropic')),
 model text not null check(model in ('gpt-6-luna','gpt-6.2-sol','claude-haiku-5-5','claude-sonnet-5-5')),
 -- USD micros per million tokens; standard tier, no cache, no tools.
 input_rate bigint not null check(input_rate between 1 and 1000000000),
 output_rate bigint not null check(output_rate between 1 and 1000000000),
 observed_at timestamptz not null, expires_at timestamptz not null,
 source text not null check(length(source) between 1 and 500),
 verified boolean not null default false, check(expires_at>observed_at),
 check((provider='openai' and model like 'gpt-%') or (provider='anthropic' and model like 'claude-%'))
);
create table orq_billing_draft.wallet (
 id uuid primary key, operator_id uuid not null references orq_billing_draft.operator(id),
 provider text not null check(provider in ('openai','anthropic')),
 org_alias text not null check(length(org_alias) between 1 and 100),
 balance bigint not null check(balance between 0 and 1000000000),
 safety bigint not null check(safety between 0 and 1000000000),
 observed_at timestamptz not null, expires_at timestamptz not null,
 source text not null check(length(source) between 1 and 500),
 verified boolean not null default false, blocked boolean not null default true,
 check(expires_at>observed_at), unique(operator_id,provider,org_alias)
);
-- Rate terms are immutable per version; verifier may explicitly revoke confidence.
create function orq_billing_draft.immutable_price()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if (to_jsonb(new)-'verified') is distinct from (to_jsonb(old)-'verified') then
 raise exception 'PRICE_VERSION_IMMUTABLE'; end if;
 return new;
end$$;
create trigger price_version_immutable before update on orq_billing_draft.price
for each row execute function orq_billing_draft.immutable_price();
-- No approval RPC: a future authenticated owner UI must create these records
-- only after explicit approval of this exact request, wallet, price and bounds.
-- Count must come from a trusted exact token counter for the unsigned body.
create table orq_billing_draft.approval (
 id uuid primary key, operator_id uuid not null references orq_billing_draft.operator(id),
 request_id uuid not null, wallet_id uuid not null references orq_billing_draft.wallet(id),
 price_id uuid not null references orq_billing_draft.price(id),
 project_key text not null check(length(project_key) between 1 and 100),
 issue_key text not null check(length(issue_key) between 1 and 100),
 execution_id uuid not null, body_sha256 text not null check(body_sha256 ~ '^[0-9a-f]{64}$'),
 input_bound integer not null check(input_bound between 1 and 8000),
 output_bound integer not null check(output_bound between 16 and 1600),
 token_count_verified boolean not null default false,
 max_micros bigint not null check(max_micros between 1 and 1000000000),
 approved_at timestamptz not null, expires_at timestamptz not null,
 revoked boolean not null default false,
 check(expires_at>approved_at and expires_at<=approved_at+interval '5 minutes'),
 unique(operator_id,request_id)
);
create table orq_billing_draft.attempt (
 operator_id uuid not null references orq_billing_draft.operator(id),
 request_id uuid not null, approval_id uuid not null unique references orq_billing_draft.approval(id),
 wallet_id uuid not null references orq_billing_draft.wallet(id),
 price_id uuid not null references orq_billing_draft.price(id),
 project_key text not null, issue_key text not null, execution_id uuid not null,
 body_sha256 text not null, input_bound integer not null, output_bound integer not null,
 provider text not null, model text not null,
 input_rate bigint not null, output_rate bigint not null,
 reserved bigint not null check(reserved>0),
 actual bigint check(actual>=0),
 state text not null check(state in ('reserved','dispatched','held','settled','cancelled')),
 created_at timestamptz not null, dispatched_at timestamptz, settled_at timestamptz,
 evidence text,
 outcome_code text, plan_sha256 text check(plan_sha256 is null or plan_sha256 ~ '^[0-9a-f]{64}$'),
 check((state='settled' and actual is not null and settled_at is not null) or (state<>'settled' and actual is null)),
 primary key(operator_id,request_id)
);
create index on orq_billing_draft.attempt(operator_id,created_at);
create index on orq_billing_draft.attempt(wallet_id,settled_at);
alter table orq_billing_draft.operator enable row level security;
alter table orq_billing_draft.price enable row level security;
alter table orq_billing_draft.wallet enable row level security;
alter table orq_billing_draft.approval enable row level security;
alter table orq_billing_draft.attempt enable row level security;
revoke all on all tables in schema orq_billing_draft from public,anon,authenticated;
-- Immutable-by-service history, separate from the current attempt state.
-- No source, raw plan, body, credentials, or caller-controlled messages.
create table orq_billing_draft.attempt_event (
 id bigint generated always as identity primary key,
 operator_id uuid not null, request_id uuid not null,
 state text not null check(state in ('reserved','dispatched','held','settled','cancelled')),
 observed_at timestamptz not null default clock_timestamp(),
 foreign key(operator_id,request_id) references orq_billing_draft.attempt(operator_id,request_id)
);
create index on orq_billing_draft.attempt_event(operator_id,request_id,id);
alter table orq_billing_draft.attempt_event enable row level security;
revoke all on orq_billing_draft.attempt_event from public,anon,authenticated;
revoke all on sequence orq_billing_draft.attempt_event_id_seq from public,anon,authenticated;
create function orq_billing_draft.log_attempt_state()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='INSERT' then
  insert into orq_billing_draft.attempt_event(operator_id,request_id,state) values(new.operator_id,new.request_id,new.state);
 elsif new.state is distinct from old.state then
  insert into orq_billing_draft.attempt_event(operator_id,request_id,state) values(new.operator_id,new.request_id,new.state);
 end if;
 return new;
end$$;
create trigger attempt_state_history after insert or update of state on orq_billing_draft.attempt
for each row execute function orq_billing_draft.log_attempt_state();

-- Integer upper rounding; numeric intermediates avoid overflow.
create function orq_billing_draft.cost(i bigint,o bigint,ir bigint,orr bigint)
returns bigint language sql immutable strict set search_path='' as $$
 select ceil((i::numeric*ir+o::numeric*orr)/1000000)::bigint
$$;
create function orq_billing_draft.reserve(p_operator uuid,p_approval uuid,p_hash text)
returns text language plpgsql security invoker set search_path='' as $$
declare s orq_billing_draft.operator%rowtype; a orq_billing_draft.approval%rowtype;
 w orq_billing_draft.wallet%rowtype; p orq_billing_draft.price%rowtype;
 t timestamptz; d timestamptz; m timestamptz; r bigint; available numeric;
 day_used numeric; month_used numeric; project_used numeric; issue_used numeric; exec_used numeric;
begin
 -- Serialize all reservations/claims/settlements for this operator across sessions.
 select * into s from orq_billing_draft.operator where id=p_operator for update;
 if not found or not s.enabled or s.paused then return 'DISABLED_OR_PAUSED'; end if;
 t:=clock_timestamp(); d:=date_trunc('day',t,'America/Campo_Grande'); m:=date_trunc('month',t,'America/Campo_Grande');
 select * into a from orq_billing_draft.approval where id=p_approval and operator_id=p_operator for update;
 if not found or a.revoked or not a.token_count_verified or a.approved_at>t or a.expires_at<=t or a.body_sha256 is distinct from p_hash then return 'APPROVAL_REQUIRED'; end if;
 if exists(select 1 from orq_billing_draft.attempt where operator_id=p_operator and request_id=a.request_id) then return 'DUPLICATE'; end if;
 if exists(select 1 from orq_billing_draft.attempt where operator_id=p_operator and state='held') then return 'RECONCILIATION_REQUIRED'; end if;
 select * into w from orq_billing_draft.wallet where id=a.wallet_id and operator_id=p_operator for update;
 if not found or w.blocked or not w.verified or w.observed_at>t or w.observed_at<t-interval '24 hours' or w.expires_at<=t then return 'BALANCE_UNKNOWN'; end if;
 select * into p from orq_billing_draft.price where id=a.price_id and provider=w.provider for share;
 if not found or not p.verified or p.observed_at>t or p.expires_at<=t then return 'PRICE_UNKNOWN'; end if;
 r:=orq_billing_draft.cost(a.input_bound,a.output_bound,p.input_rate,p.output_rate);
 if r>a.max_micros then return 'APPROVAL_CAP'; end if;
 -- Snapshot is a verified available-credit reference. Subtract only settlements
 -- after its observation, plus every outstanding hold; never reset old holds.
 select w.balance-w.safety-coalesce(sum(case when state in ('reserved','dispatched','held') then reserved when state='settled' and settled_at>=w.observed_at then actual else 0 end),0)
 into available from orq_billing_draft.attempt where operator_id=p_operator and wallet_id=w.id;
 if available<r then return 'INSUFFICIENT_BALANCE'; end if;
 -- Outstanding reservations from prior periods count until resolved.
 select coalesce(sum(v) filter(where created_at>=d or open),0),
 coalesce(sum(v) filter(where created_at>=m or open),0),
 coalesce(sum(v) filter(where project_key=a.project_key and (created_at>=m or open)),0),
 coalesce(sum(v) filter(where project_key=a.project_key and issue_key=a.issue_key),0),
 coalesce(sum(v) filter(where execution_id=a.execution_id),0)
 into day_used,month_used,project_used,issue_used,exec_used
 from (select *,state in ('reserved','dispatched','held') as open,
 case when state='settled' then actual when state in ('reserved','dispatched','held') then reserved else 0 end as v
 from orq_billing_draft.attempt where operator_id=p_operator) x;
 if day_used+r>s.day_cap or month_used+r>s.month_cap or project_used+r>s.project_cap
 or issue_used+r>s.issue_cap or exec_used+r>s.execution_cap then return 'BUDGET_EXCEEDED'; end if;
 insert into orq_billing_draft.attempt(operator_id,request_id,approval_id,wallet_id,price_id,project_key,issue_key,execution_id,body_sha256,input_bound,output_bound,provider,model,input_rate,output_rate,reserved,state,created_at)
 values(p_operator,a.request_id,a.id,w.id,p.id,a.project_key,a.issue_key,a.execution_id,a.body_sha256,a.input_bound,a.output_bound,p.provider,p.model,p.input_rate,p.output_rate,r,'reserved',t);
 return 'RESERVED';
end$$;
-- Single-use dispatch claim. No network call exists in this draft.
create function orq_billing_draft.claim(p_operator uuid,p_request uuid,p_hash text)
returns text language plpgsql security invoker set search_path='' as $$
declare s orq_billing_draft.operator%rowtype; x orq_billing_draft.attempt%rowtype;
 a orq_billing_draft.approval%rowtype; w orq_billing_draft.wallet%rowtype; t timestamptz; d timestamptz; m timestamptz;
 available numeric; day_used numeric; month_used numeric; project_used numeric; issue_used numeric; exec_used numeric;
begin
 select * into s from orq_billing_draft.operator where id=p_operator for update;
 if not found or not s.enabled or s.paused then return 'DISABLED_OR_PAUSED'; end if;
 t:=clock_timestamp();
 select * into x from orq_billing_draft.attempt where operator_id=p_operator and request_id=p_request for update;
 if not found or x.state<>'reserved' or x.body_sha256 is distinct from p_hash then return 'NO_CLAIM'; end if;
 select * into a from orq_billing_draft.approval where id=x.approval_id for update;
 select * into w from orq_billing_draft.wallet where id=x.wallet_id and operator_id=p_operator for update;
 if not found or w.provider<>x.provider or not w.verified or w.blocked or w.observed_at>t or w.observed_at<t-interval '24 hours' or w.expires_at<=t then return 'STALE_RESERVATION'; end if;
 if a.revoked or not a.token_count_verified or a.expires_at<=t or a.body_sha256<>x.body_sha256 or a.max_micros<x.reserved
 or a.wallet_id<>x.wallet_id or a.price_id<>x.price_id or a.input_bound<>x.input_bound or a.output_bound<>x.output_bound
 or a.project_key<>x.project_key or a.issue_key<>x.issue_key or a.execution_id<>x.execution_id
 or not exists(select 1 from orq_billing_draft.price where id=x.price_id and provider=x.provider and model=x.model and verified and observed_at<=t and expires_at>t and input_rate=x.input_rate and output_rate=x.output_rate)
 or x.created_at<date_trunc('day',t,'America/Campo_Grande') then return 'STALE_RESERVATION'; end if;
 if exists(select 1 from orq_billing_draft.attempt where operator_id=p_operator and state in ('dispatched','held')) then return 'DISPATCH_OR_RECONCILIATION_PENDING'; end if;
 -- Recheck all limits after reservation; an administrator may have lowered a cap
 -- or supplied a less favorable reference balance before this dispatch claim.
 select w.balance-w.safety-coalesce(sum(case when state in ('reserved','dispatched','held') then reserved when state='settled' and settled_at>=w.observed_at then actual else 0 end),0)
 into available from orq_billing_draft.attempt where operator_id=p_operator and wallet_id=w.id;
 if available<0 then return 'INSUFFICIENT_BALANCE'; end if;
 d:=date_trunc('day',t,'America/Campo_Grande'); m:=date_trunc('month',t,'America/Campo_Grande');
 select coalesce(sum(v) filter(where created_at>=d or open),0),
 coalesce(sum(v) filter(where created_at>=m or open),0),
 coalesce(sum(v) filter(where project_key=x.project_key and (created_at>=m or open)),0),
 coalesce(sum(v) filter(where project_key=x.project_key and issue_key=x.issue_key),0),
 coalesce(sum(v) filter(where execution_id=x.execution_id),0)
 into day_used,month_used,project_used,issue_used,exec_used
 from (select *,state in ('reserved','dispatched','held') as open,case when state='settled' then actual when state in ('reserved','dispatched','held') then reserved else 0 end as v
 from orq_billing_draft.attempt where operator_id=p_operator) q;
 if day_used>s.day_cap or month_used>s.month_cap or project_used>s.project_cap or issue_used>s.issue_cap or exec_used>s.execution_cap then return 'BUDGET_EXCEEDED'; end if;
 update orq_billing_draft.attempt set state='dispatched',dispatched_at=t where operator_id=p_operator and request_id=p_request;
 return 'CLAIMED';
end$$;
-- Only a trusted, future service may call settle, using provider-reported
-- usage verified for the selected price/tier, not values supplied by browser.
create function orq_billing_draft.settle(p_operator uuid,p_request uuid,p_input bigint,p_output bigint,p_verified boolean)
returns text language plpgsql security invoker set search_path='' as $$
declare x orq_billing_draft.attempt%rowtype; r bigint; t timestamptz;
begin
 perform 1 from orq_billing_draft.operator where id=p_operator for update;
 if not found then return 'NO_OPERATOR'; end if;
 t:=clock_timestamp();
 select * into x from orq_billing_draft.attempt where operator_id=p_operator and request_id=p_request for update;
 if not found or x.state<>'dispatched' then return 'NO_SETTLEMENT'; end if;
 if p_verified is not true or p_input is null or p_output is null or p_input<0 or p_output<0 or p_input>x.input_bound or p_output>x.output_bound then
 update orq_billing_draft.attempt set state='held',evidence='UNVERIFIED_USAGE' where operator_id=p_operator and request_id=p_request;
 update orq_billing_draft.operator set paused=true where id=p_operator;
 return 'HELD';
 end if;
 r:=orq_billing_draft.cost(p_input,p_output,x.input_rate,x.output_rate);
 if r>x.reserved then
 update orq_billing_draft.attempt set state='held',evidence='OVER_RESERVATION' where operator_id=p_operator and request_id=p_request;
 update orq_billing_draft.operator set paused=true where id=p_operator;
 return 'HELD';
 end if;
 update orq_billing_draft.attempt set state='settled',actual=r,settled_at=t,evidence='VERIFIED_USAGE' where operator_id=p_operator and request_id=p_request;
 return 'SETTLED';
end$$;
-- Pre-dispatch cancellation only. Once claimed, unknown consumption is held.
create function orq_billing_draft.cancel_reserved(p_operator uuid,p_request uuid)
returns text language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from orq_billing_draft.operator where id=p_operator for update;
 update orq_billing_draft.attempt set state='cancelled',evidence='NOT_DISPATCHED' where operator_id=p_operator and request_id=p_request and state='reserved';
 if found then return 'CANCELLED'; end if; return 'NO_CANCELLATION';
end$$;
-- Explicit reconciliation of a held charge using authoritative billing evidence.
-- Record overage honestly; keep operator paused until reviewed/reapproved.
create function orq_billing_draft.reconcile(p_operator uuid,p_request uuid,p_actual bigint,p_evidence text)
returns text language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from orq_billing_draft.operator where id=p_operator for update;
 if p_actual is null or p_actual<0 or p_actual>1000000000 or p_evidence is null or length(p_evidence) not between 1 and 150 then return 'INVALID_RECONCILIATION'; end if;
 update orq_billing_draft.attempt set state='settled',actual=p_actual,settled_at=clock_timestamp(),evidence=p_evidence where operator_id=p_operator and request_id=p_request and state='held';
 if not found then return 'NO_RECONCILIATION'; end if;
 update orq_billing_draft.operator set paused=true where id=p_operator;
 return 'RECONCILED_PAUSED';
end$$;
-- A verified wallet reference supersedes settled amounts only when measured
-- strictly after all known settlements; outstanding holds prevent refresh.
create function orq_billing_draft.refresh_wallet(p_operator uuid,p_wallet uuid,p_balance bigint,p_safety bigint,p_observed timestamptz,p_expires timestamptz,p_source text,p_verified boolean)
returns text language plpgsql security invoker set search_path='' as $$
declare w orq_billing_draft.wallet%rowtype; t timestamptz;
begin
 perform 1 from orq_billing_draft.operator where id=p_operator for update;
 if not found then return 'NO_OPERATOR'; end if;
 t:=clock_timestamp();
 select * into w from orq_billing_draft.wallet where id=p_wallet and operator_id=p_operator for update;
 if not found then return 'NO_WALLET'; end if;
 if p_verified is not true or p_balance is null or p_balance<0 or p_balance>1000000000 or p_safety is null or p_safety<0 or p_safety>1000000000
 or p_observed is null or p_expires is null or p_observed<=w.observed_at or p_observed>t or p_observed<t-interval '24 hours' or p_expires<=t
 or p_expires<=p_observed or p_source is null or length(p_source) not between 1 and 500 then return 'INVALID_SNAPSHOT'; end if;
 if exists(select 1 from orq_billing_draft.attempt where operator_id=p_operator and wallet_id=p_wallet and (state in ('reserved','dispatched','held') or (state='settled' and settled_at>=p_observed))) then return 'RECONCILIATION_REQUIRED'; end if;
 update orq_billing_draft.wallet set balance=p_balance,safety=p_safety,observed_at=p_observed,expires_at=p_expires,source=p_source,verified=true
 where operator_id=p_operator and id=p_wallet;
 -- Refresh never unblocks a paused operator or a blocked provider.
 return 'REFRESHED';
end$$;
-- Wire binding: the trusted future service supplies the digest of the exact
-- unsigned body and its independently verified token bounds. These interfaces
-- intentionally never receive body content or a credential. A future role must
-- be restricted to these checked entry points, not the underlying primitives.
create function orq_billing_draft.reserve_prepared(p_operator uuid,p_approval uuid,p_request uuid,p_hash text,p_provider text,p_model text,p_input_bound integer,p_output_bound integer)
returns text language plpgsql security invoker set search_path='' as $$
declare a orq_billing_draft.approval%rowtype; p orq_billing_draft.price%rowtype;
begin
 perform 1 from orq_billing_draft.operator where id=p_operator for update;
 if not found then return 'NO_OPERATOR'; end if;
 select * into a from orq_billing_draft.approval where id=p_approval and operator_id=p_operator for update;
 if not found or a.request_id is distinct from p_request or a.body_sha256 is distinct from p_hash
 or a.input_bound is distinct from p_input_bound or a.output_bound is distinct from p_output_bound then return 'PREPARED_REQUEST_MISMATCH'; end if;
 select * into p from orq_billing_draft.price where id=a.price_id for share;
 if not found or p.provider is distinct from p_provider or p.model is distinct from p_model then return 'PREPARED_REQUEST_MISMATCH'; end if;
 return orq_billing_draft.reserve(p_operator,p_approval,p_hash);
end$$;
create function orq_billing_draft.claim_prepared(p_operator uuid,p_approval uuid,p_request uuid,p_hash text,p_provider text,p_model text,p_input_bound integer,p_output_bound integer)
returns text language plpgsql security invoker set search_path='' as $$
declare x orq_billing_draft.attempt%rowtype;
begin
 perform 1 from orq_billing_draft.operator where id=p_operator for update;
 if not found then return 'NO_OPERATOR'; end if;
 select * into x from orq_billing_draft.attempt where operator_id=p_operator and request_id=p_request for update;
 if not found or x.approval_id is distinct from p_approval or x.body_sha256 is distinct from p_hash
 or x.provider is distinct from p_provider or x.model is distinct from p_model
 or x.input_bound is distinct from p_input_bound or x.output_bound is distinct from p_output_bound then return 'PREPARED_REQUEST_MISMATCH'; end if;
 return orq_billing_draft.claim(p_operator,p_request,p_hash);
end$$;
-- Offline fixture only: settle and record the plan validation outcome
-- atomically. No raw plan text. A trusted service must verify any paid receipt
-- independently; this function is not a paid settlement endpoint.
create function orq_billing_draft.finish_simulated(p_operator uuid,p_approval uuid,p_request uuid,p_hash text,p_input bigint,p_output bigint,p_verified boolean,p_code text,p_plan_hash text)
returns text language plpgsql security invoker set search_path='' as $$
declare x orq_billing_draft.attempt%rowtype; v text;
begin
 perform 1 from orq_billing_draft.operator where id=p_operator for update;
 if not found then return 'NO_OPERATOR'; end if;
 select * into x from orq_billing_draft.attempt where operator_id=p_operator and request_id=p_request for update;
 if not found or x.approval_id is distinct from p_approval or x.body_sha256 is distinct from p_hash or x.state<>'dispatched' then return 'NO_SETTLEMENT'; end if;
 if p_code is null or p_code !~ '^[A-Z_]{2,64}$'
 or (p_code='OK' and (p_plan_hash is null or p_plan_hash !~ '^[0-9a-f]{64}$'))
 or (p_code<>'OK' and p_plan_hash is not null) then return 'INVALID_FINISH'; end if;
 v:=orq_billing_draft.settle(p_operator,p_request,p_input,p_output,p_verified);
 if v not in ('SETTLED','HELD') then return v; end if;
 update orq_billing_draft.attempt set outcome_code=p_code,
  plan_sha256=case when v='SETTLED' and p_code='OK' then p_plan_hash else null end
 where operator_id=p_operator and request_id=p_request;
 if v='HELD' or p_code<>'OK' then update orq_billing_draft.operator set paused=true where id=p_operator; end if;
 return v;
end$$;
-- Read-only recovery inspection. Do not expose body, plan, pricing record,
-- approval identity or source material; never use this as authorization.
create function orq_billing_draft.inspect_attempt(p_operator uuid,p_request uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('requestId',x.request_id,'state',x.state,
 'provider',x.provider,'model',x.model,'reservedMicros',x.reserved,
 'actualMicros',x.actual,'outcomeCode',x.outcome_code,'planSha256',x.plan_sha256,
 'createdAt',x.created_at,'dispatchedAt',x.dispatched_at,'settledAt',x.settled_at,
 'paused',s.paused,'history',(select coalesce(jsonb_agg(jsonb_build_object('state',e.state,'at',e.observed_at) order by e.id),'[]'::jsonb)
 from orq_billing_draft.attempt_event e where e.operator_id=x.operator_id and e.request_id=x.request_id))
 from orq_billing_draft.attempt x join orq_billing_draft.operator s on s.id=x.operator_id
 where x.operator_id=p_operator and x.request_id=p_request
$$;
-- Restart recovery. A claimed request can NEVER be retried or released based
-- on age. Wait 60s (well beyond pilot client's 15s maximum), then hold and
-- pause. A reserved-only attempt can be cancelled after approval expires,
-- under the same operator lock that Claim uses. History survives both.
create function orq_billing_draft.recover_abandoned(p_operator uuid,p_request uuid)
returns text language plpgsql security invoker set search_path='' as $$
declare x orq_billing_draft.attempt%rowtype; a orq_billing_draft.approval%rowtype; t timestamptz;
begin
 perform 1 from orq_billing_draft.operator where id=p_operator for update;
 if not found then return 'NO_OPERATOR'; end if;
 t:=clock_timestamp();
 select * into x from orq_billing_draft.attempt where operator_id=p_operator and request_id=p_request for update;
 if not found then return 'NO_ATTEMPT'; end if;
 if x.state in ('settled','cancelled') then return 'ALREADY_TERMINAL'; end if;
 if x.state='held' then return 'RECONCILIATION_REQUIRED'; end if;
 if x.state='reserved' then
  select * into a from orq_billing_draft.approval where id=x.approval_id for update;
  if not found or a.expires_at<=t or a.revoked then
   update orq_billing_draft.attempt set state='cancelled',evidence='APPROVAL_EXPIRED_BEFORE_DISPATCH' where operator_id=p_operator and request_id=p_request;
   return 'CANCELLED_EXPIRED';
  end if;
  return 'RESERVATION_ACTIVE';
 end if;
 if x.dispatched_at is null or x.dispatched_at>t-interval '60 seconds' then return 'DISPATCH_ACTIVE'; end if;
 update orq_billing_draft.attempt set state='held',evidence='ABANDONED_DISPATCH',outcome_code='INTERRUPTED' where operator_id=p_operator and request_id=p_request;
 update orq_billing_draft.operator set paused=true where id=p_operator;
 return 'HELD_ABANDONED';
end$$;
revoke all on all functions in schema orq_billing_draft from public,anon,authenticated;
