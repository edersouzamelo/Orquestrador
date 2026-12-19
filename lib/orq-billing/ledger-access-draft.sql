-- Candidate only. Apply solely after ledger-draft.sql in disposable DB.
-- No LOGIN role, password, public RPC or production deployment is created.
create role orq_billing_fn_owner nologin nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls;
create role orq_billing_worker nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create schema orq_billing_api;
revoke all on schema orq_billing_api from public,anon,authenticated;
grant usage on schema orq_billing_api to orq_billing_worker,orq_billing_fn_owner;
grant usage on schema orq_billing_draft to orq_billing_fn_owner;
-- A real role must be provisioned separately, never by the worker. OID +
-- name binding prevents a deleted/recreated same-name login inheriting scope.
create table orq_billing_api.worker_binding (
 login_role name primary key,
 login_oid oid not null unique,
 operator_id uuid not null references orq_billing_draft.operator(id),
 enabled boolean not null default false
);
alter table orq_billing_api.worker_binding enable row level security;
revoke all on orq_billing_api.worker_binding from public,anon,authenticated,orq_billing_worker;
grant select on orq_billing_api.worker_binding to orq_billing_fn_owner;
create policy worker_binding_reader on orq_billing_api.worker_binding for select to orq_billing_fn_owner using (true);

-- SESSION_USER is the authenticated PostgreSQL login, not a caller argument
-- and not CURRENT_USER (which becomes the definer inside these functions).
create function orq_billing_api.worker_allowed(p_operator uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists(select 1 from orq_billing_api.worker_binding b join pg_catalog.pg_roles r
 on r.oid=b.login_oid and r.rolname=b.login_role
 where b.enabled and b.operator_id=p_operator and r.rolname=session_user
 and r.rolcanlogin and not r.rolsuper and not r.rolbypassrls and not r.rolcreaterole
 and not r.rolcreatedb and not r.rolreplication
 and pg_catalog.pg_has_role(r.oid,'orq_billing_worker','member'))
$$;
-- No direct data grants to the worker. Narrow privileges for the NOLOGIN
-- function owner. SELECT FOR UPDATE / SHARE requires column UPDATE grants;
-- RLS WITH CHECK false prevents actual writes to the approval/price/wallet.
grant select on orq_billing_draft.operator,orq_billing_draft.approval,orq_billing_draft.wallet,orq_billing_draft.price,orq_billing_draft.attempt,orq_billing_draft.attempt_event to orq_billing_fn_owner;
grant update(paused) on orq_billing_draft.operator to orq_billing_fn_owner;
grant update(revoked) on orq_billing_draft.approval to orq_billing_fn_owner;
grant update(blocked) on orq_billing_draft.wallet to orq_billing_fn_owner;
grant update(verified) on orq_billing_draft.price to orq_billing_fn_owner;
grant insert,update on orq_billing_draft.attempt to orq_billing_fn_owner;
grant insert on orq_billing_draft.attempt_event to orq_billing_fn_owner;
grant usage on sequence orq_billing_draft.attempt_event_id_seq to orq_billing_fn_owner;
create policy scoped_operator_read on orq_billing_draft.operator for select to orq_billing_fn_owner using (orq_billing_api.worker_allowed(id));
create policy scoped_operator_pause on orq_billing_draft.operator for update to orq_billing_fn_owner using (orq_billing_api.worker_allowed(id)) with check (orq_billing_api.worker_allowed(id));
create policy scoped_approval_read on orq_billing_draft.approval for select to orq_billing_fn_owner using (orq_billing_api.worker_allowed(operator_id));
create policy scoped_approval_lock on orq_billing_draft.approval for update to orq_billing_fn_owner using (orq_billing_api.worker_allowed(operator_id)) with check (false);
create policy scoped_wallet_read on orq_billing_draft.wallet for select to orq_billing_fn_owner using (orq_billing_api.worker_allowed(operator_id));
create policy scoped_wallet_lock on orq_billing_draft.wallet for update to orq_billing_fn_owner using (orq_billing_api.worker_allowed(operator_id)) with check (false);
create policy tariff_read on orq_billing_draft.price for select to orq_billing_fn_owner using (true);
create policy tariff_lock on orq_billing_draft.price for update to orq_billing_fn_owner using (true) with check (false);
create policy scoped_attempt_read on orq_billing_draft.attempt for select to orq_billing_fn_owner using (orq_billing_api.worker_allowed(operator_id));
create policy scoped_attempt_insert on orq_billing_draft.attempt for insert to orq_billing_fn_owner with check (orq_billing_api.worker_allowed(operator_id));
create policy scoped_attempt_update on orq_billing_draft.attempt for update to orq_billing_fn_owner using (orq_billing_api.worker_allowed(operator_id)) with check (orq_billing_api.worker_allowed(operator_id));
create policy scoped_event_read on orq_billing_draft.attempt_event for select to orq_billing_fn_owner using (orq_billing_api.worker_allowed(operator_id));
create policy scoped_event_insert on orq_billing_draft.attempt_event for insert to orq_billing_fn_owner with check (orq_billing_api.worker_allowed(operator_id));

grant execute on function
 orq_billing_draft.cost(bigint,bigint,bigint,bigint),
 orq_billing_draft.reserve(uuid,uuid,text),
 orq_billing_draft.claim(uuid,uuid,text),
 orq_billing_draft.settle(uuid,uuid,bigint,bigint,boolean),
 orq_billing_draft.cancel_reserved(uuid,uuid),
 orq_billing_draft.reserve_prepared(uuid,uuid,uuid,text,text,text,integer,integer),
 orq_billing_draft.claim_prepared(uuid,uuid,uuid,text,text,text,integer,integer),
 orq_billing_draft.finish_simulated(uuid,uuid,uuid,text,bigint,bigint,boolean,text,text),
 orq_billing_draft.inspect_attempt(uuid,uuid),
 orq_billing_draft.recover_abandoned(uuid,uuid),
 orq_billing_draft.log_attempt_state()
 to orq_billing_fn_owner;

-- Only these six scoped SECURITY DEFINER functions may be executed by the
-- worker. Definer is the constrained, NOLOGIN, NOBYPASSRLS role, not admin.
-- No function to activate, reset, fund, approve, change price or reconcile.
create function orq_billing_api.reserve_prepared(p_operator uuid,p_approval uuid,p_request uuid,p_hash text,p_provider text,p_model text,p_input_bound integer,p_output_bound integer)
returns text language plpgsql security definer set search_path='' as $$
begin
 if not orq_billing_api.worker_allowed(p_operator) then raise exception 'worker scope denied' using errcode='42501'; end if;
 return orq_billing_draft.reserve_prepared(p_operator,p_approval,p_request,p_hash,p_provider,p_model,p_input_bound,p_output_bound);
end$$;
create function orq_billing_api.claim_prepared(p_operator uuid,p_approval uuid,p_request uuid,p_hash text,p_provider text,p_model text,p_input_bound integer,p_output_bound integer)
returns text language plpgsql security definer set search_path='' as $$
begin
 if not orq_billing_api.worker_allowed(p_operator) then raise exception 'worker scope denied' using errcode='42501'; end if;
 return orq_billing_draft.claim_prepared(p_operator,p_approval,p_request,p_hash,p_provider,p_model,p_input_bound,p_output_bound);
end$$;
create function orq_billing_api.finish_simulated(p_operator uuid,p_approval uuid,p_request uuid,p_hash text,p_input bigint,p_output bigint,p_verified boolean,p_code text,p_plan_hash text)
returns text language plpgsql security definer set search_path='' as $$
begin
 if not orq_billing_api.worker_allowed(p_operator) then raise exception 'worker scope denied' using errcode='42501'; end if;
 return orq_billing_draft.finish_simulated(p_operator,p_approval,p_request,p_hash,p_input,p_output,p_verified,p_code,p_plan_hash);
end$$;
create function orq_billing_api.cancel_reserved(p_operator uuid,p_request uuid)
returns text language plpgsql security definer set search_path='' as $$
begin
 if not orq_billing_api.worker_allowed(p_operator) then raise exception 'worker scope denied' using errcode='42501'; end if;
 return orq_billing_draft.cancel_reserved(p_operator,p_request);
end$$;
create function orq_billing_api.inspect_attempt(p_operator uuid,p_request uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not orq_billing_api.worker_allowed(p_operator) then raise exception 'worker scope denied' using errcode='42501'; end if;
 return orq_billing_draft.inspect_attempt(p_operator,p_request);
end$$;
create function orq_billing_api.recover_abandoned(p_operator uuid,p_request uuid)
returns text language plpgsql security definer set search_path='' as $$
begin
 if not orq_billing_api.worker_allowed(p_operator) then raise exception 'worker scope denied' using errcode='42501'; end if;
 return orq_billing_draft.recover_abandoned(p_operator,p_request);
end$$;

-- Owner transfer requires CREATE on the schema; revoke immediately. The
-- new owner does not own the ledger tables and remains bound by RLS.
grant create on schema orq_billing_api to orq_billing_fn_owner;
alter function orq_billing_api.worker_allowed(uuid) owner to orq_billing_fn_owner;
alter function orq_billing_api.reserve_prepared(uuid,uuid,uuid,text,text,text,integer,integer) owner to orq_billing_fn_owner;
alter function orq_billing_api.claim_prepared(uuid,uuid,uuid,text,text,text,integer,integer) owner to orq_billing_fn_owner;
alter function orq_billing_api.finish_simulated(uuid,uuid,uuid,text,bigint,bigint,boolean,text,text) owner to orq_billing_fn_owner;
alter function orq_billing_api.cancel_reserved(uuid,uuid) owner to orq_billing_fn_owner;
alter function orq_billing_api.inspect_attempt(uuid,uuid) owner to orq_billing_fn_owner;
alter function orq_billing_api.recover_abandoned(uuid,uuid) owner to orq_billing_fn_owner;
revoke create on schema orq_billing_api from orq_billing_fn_owner;
revoke all on all functions in schema orq_billing_api from public,anon,authenticated,orq_billing_worker;
grant execute on function
 orq_billing_api.reserve_prepared(uuid,uuid,uuid,text,text,text,integer,integer),
 orq_billing_api.claim_prepared(uuid,uuid,uuid,text,text,text,integer,integer),
 orq_billing_api.finish_simulated(uuid,uuid,uuid,text,bigint,bigint,boolean,text,text),
 orq_billing_api.cancel_reserved(uuid,uuid),
 orq_billing_api.inspect_attempt(uuid,uuid),
 orq_billing_api.recover_abandoned(uuid,uuid)
 to orq_billing_worker;
