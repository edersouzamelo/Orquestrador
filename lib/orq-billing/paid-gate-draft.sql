-- Additive candidate. Apply only after the private Civil bootstrap in a
-- disposable database. No LOGIN, approved budget, real key or active binding.
create role orq_billing_paid_worker nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant usage on schema orq_billing_api to orq_billing_paid_worker;
create table orq_billing_api.paid_scope (
 operator_id uuid primary key references orq_billing_draft.operator(id),
 project_id text not null check(project_id ~ '^proj_[A-Za-z0-9_-]{3,180}$'),
 credential_sha256 text not null check(credential_sha256 ~ '^[a-f0-9]{64}$'),
 enabled boolean not null default false
);
-- Admin only; deliberate second attestation tying real approval to key/project.
create table orq_billing_api.paid_approval (
 approval_id uuid primary key references orq_billing_draft.approval(id),
 operator_id uuid not null references orq_billing_api.paid_scope(operator_id),
 project_id text not null check(project_id ~ '^proj_[A-Za-z0-9_-]{3,180}$'),
 credential_sha256 text not null check(credential_sha256 ~ '^[a-f0-9]{64}$')
);
create table orq_billing_api.paid_receipt (
 operator_id uuid not null,
 request_id uuid not null,
 code text not null check(code ~ '^[A-Z_]{2,64}$'),
 input_tokens bigint check(input_tokens between 0 and 9007199254740991),
 output_tokens bigint check(output_tokens between 0 and 9007199254740991),
 cached_tokens bigint check(cached_tokens between 0 and input_tokens),
 tariff_compatible boolean,
 provider_request_id text check(provider_request_id ~ '^req_[A-Za-z0-9_-]{1,180}$'),
 provider_response_id text check(provider_response_id ~ '^resp_[A-Za-z0-9_-]{1,180}$'),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(operator_id,request_id),
 foreign key(operator_id,request_id) references orq_billing_draft.attempt(operator_id,request_id),
 check((input_tokens is null)=(output_tokens is null))
);
alter table orq_billing_api.paid_scope enable row level security;
alter table orq_billing_api.paid_approval enable row level security;
alter table orq_billing_api.paid_receipt enable row level security;
revoke all on orq_billing_api.paid_scope,orq_billing_api.paid_approval,orq_billing_api.paid_receipt from public,anon,authenticated,service_role,orq_billing_worker,orq_billing_paid_worker;
grant select on orq_billing_api.paid_scope,orq_billing_api.paid_approval to orq_billing_fn_owner;
grant insert on orq_billing_api.paid_receipt to orq_billing_fn_owner;
create policy scope_reader on orq_billing_api.paid_scope for select to orq_billing_fn_owner using (true);
create policy approval_reader on orq_billing_api.paid_approval for select to orq_billing_fn_owner using (true);
create policy receipt_writer on orq_billing_api.paid_receipt for insert to orq_billing_fn_owner with check (orq_billing_api.worker_allowed(operator_id));

-- Replace the common RLS predicate, not the tested financial arithmetic.
-- A paid-scoped operator can never be accessed through the simulation role,
-- even if a separate simulator binding is accidentally pointed there.
grant orq_billing_fn_owner to postgres with inherit false, set true;
grant create on schema orq_billing_api to orq_billing_fn_owner;
set role orq_billing_fn_owner;
create or replace function orq_billing_api.worker_allowed(p_operator uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists(select 1 from orq_billing_api.worker_binding b join pg_catalog.pg_roles r
  on r.oid=b.login_oid and r.rolname=b.login_role
  where b.enabled and b.operator_id=p_operator and r.rolname=session_user
  and r.rolcanlogin and not r.rolsuper and not r.rolbypassrls and not r.rolcreaterole
  and not r.rolcreatedb and not r.rolreplication
  and (
   (pg_catalog.pg_has_role(r.oid,'orq_billing_worker','member')
    and not pg_catalog.pg_has_role(r.oid,'orq_billing_paid_worker','member')
    and not exists(select 1 from orq_billing_api.paid_scope s where s.operator_id=p_operator))
   or
   (pg_catalog.pg_has_role(r.oid,'orq_billing_paid_worker','member')
    and not pg_catalog.pg_has_role(r.oid,'orq_billing_worker','member')
    and exists(select 1 from orq_billing_api.paid_scope s where s.operator_id=p_operator and s.enabled))
  ))
$$;

-- One committed transaction: verify explicit paid scope/approval, reserve
-- worst-case cost, claim exclusively. The existing operator lock serializes.
-- A refusal rolls back any new reservation (exception in subtransaction).
create function orq_billing_api.claim_paid(p_operator uuid,p_approval uuid,p_request uuid,p_hash text,p_provider text,p_model text,p_input integer,p_output integer,p_project text,p_key_hash text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v text; x orq_billing_draft.attempt%rowtype; expiry timestamptz;
begin
 if not orq_billing_api.worker_allowed(p_operator) or not pg_catalog.pg_has_role(session_user,'orq_billing_paid_worker','member') then
  raise exception 'paid worker scope denied' using errcode='42501';
 end if;
 perform 1 from orq_billing_draft.operator where id=p_operator for update;
 if not found or p_provider is distinct from 'openai' or not exists(
  select 1 from orq_billing_api.paid_scope s join orq_billing_api.paid_approval a on a.operator_id=s.operator_id
  where s.operator_id=p_operator and s.enabled and a.approval_id=p_approval and s.project_id=p_project
  and a.project_id=p_project and s.credential_sha256=p_key_hash and a.credential_sha256=p_key_hash)
 then return jsonb_build_object('status','PAID_APPROVAL_REQUIRED'); end if;
 begin
  v:=orq_billing_draft.reserve_prepared(p_operator,p_approval,p_request,p_hash,p_provider,p_model,p_input,p_output);
  if v<>'RESERVED' then return jsonb_build_object('status',v); end if;
  v:=orq_billing_draft.claim_prepared(p_operator,p_approval,p_request,p_hash,p_provider,p_model,p_input,p_output);
  if v<>'CLAIMED' then raise exception 'CLAIM_DENIED' using errcode='P0002'; end if;
 exception when no_data_found then return jsonb_build_object('status','CLAIM_DENIED');
 end;
 select * into strict x from orq_billing_draft.attempt where operator_id=p_operator and request_id=p_request;
 select expires_at into strict expiry from orq_billing_draft.approval where id=p_approval and operator_id=p_operator;
 return jsonb_build_object('status','CLAIMED_PAID','operatorId',p_operator,'approvalId',p_approval,'requestId',p_request,
  'provider',p_provider,'model',p_model,'bodySha256',p_hash,'inputBound',p_input,'outputBound',p_output,
  'projectId',p_project,'credentialSha256',p_key_hash,'reservedMicros',x.reserved,
  'expiresAtMs',floor(extract(epoch from expiry)*1000)::bigint);
end$$;

-- No paid settlement function is granted to the worker. Receipt always
-- preserves the full reservation and pauses further spend for reconciliation.
create function orq_billing_api.record_paid_receipt(p_operator uuid,p_approval uuid,p_request uuid,p_hash text,p_provider text,p_model text,p_input integer,p_output integer,p_project text,p_key_hash text,p_code text,p_in bigint,p_out bigint,p_cached bigint,p_tariff boolean,p_provider_req text,p_provider_resp text)
returns text language plpgsql security definer set search_path='' as $$
declare x orq_billing_draft.attempt%rowtype;
begin
 if not orq_billing_api.worker_allowed(p_operator) or not pg_catalog.pg_has_role(session_user,'orq_billing_paid_worker','member') then
  raise exception 'paid worker scope denied' using errcode='42501';
 end if;
 perform 1 from orq_billing_draft.operator where id=p_operator for update;
 if not found then return 'NO_OPERATOR'; end if;
 select * into x from orq_billing_draft.attempt where operator_id=p_operator and request_id=p_request for update;
 if not found or x.state<>'dispatched' or x.approval_id is distinct from p_approval
  or x.body_sha256 is distinct from p_hash or x.provider is distinct from p_provider or x.model is distinct from p_model
  or x.input_bound is distinct from p_input or x.output_bound is distinct from p_output
  or not exists(select 1 from orq_billing_api.paid_scope s join orq_billing_api.paid_approval a on a.operator_id=s.operator_id
   where s.operator_id=p_operator and s.enabled and a.approval_id=p_approval and s.project_id=p_project
    and a.project_id=p_project and s.credential_sha256=p_key_hash and a.credential_sha256=p_key_hash)
 then return 'NO_RECEIPT'; end if;
 insert into orq_billing_api.paid_receipt(operator_id,request_id,code,input_tokens,output_tokens,cached_tokens,tariff_compatible,provider_request_id,provider_response_id)
 values(p_operator,p_request,p_code,p_in,p_out,p_cached,p_tariff,p_provider_req,p_provider_resp);
 update orq_billing_draft.attempt set state='held',evidence='PROVIDER_RECEIPT_PENDING_RECONCILIATION',outcome_code=p_code
 where operator_id=p_operator and request_id=p_request;
 update orq_billing_draft.operator set paused=true where id=p_operator;
 return 'HELD';
end$$;
revoke all on function
 orq_billing_api.claim_paid(uuid,uuid,uuid,text,text,text,integer,integer,text,text),
 orq_billing_api.record_paid_receipt(uuid,uuid,uuid,text,text,text,integer,integer,text,text,text,bigint,bigint,bigint,boolean,text,text)
 from public,anon,authenticated,service_role,orq_billing_worker,orq_billing_paid_worker;
grant execute on function
 orq_billing_api.claim_paid(uuid,uuid,uuid,text,text,text,integer,integer,text,text),
 orq_billing_api.record_paid_receipt(uuid,uuid,uuid,text,text,text,integer,integer,text,text,text,bigint,bigint,bigint,boolean,text,text)
 to orq_billing_paid_worker;
reset role;
revoke create on schema orq_billing_api from orq_billing_fn_owner;
revoke set option for orq_billing_fn_owner from postgres;
-- No configuration or secret seeded. No paid capability delegated.
