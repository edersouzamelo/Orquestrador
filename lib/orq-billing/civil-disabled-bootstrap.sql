-- EDE-388/389 pilot installation in Civil, additive only. Run after the
-- approved ledger/access SQL and explicit service_role revocations.
-- No login, password, provider, balance, price, approval, or spending.
create role orq_billing_pilot nologin nosuperuser nocreatedb nocreaterole inherit noreplication nobypassrls connection limit 2;
grant orq_billing_worker to orq_billing_pilot;
alter role orq_billing_pilot set search_path to pg_catalog;
alter role orq_billing_pilot set statement_timeout to '10s';
alter role orq_billing_pilot set lock_timeout to '5s';
alter role orq_billing_pilot set idle_in_transaction_session_timeout to '15s';
with new_operator as (
 insert into orq_billing_draft.operator(id) values(gen_random_uuid()) returning id
)
insert into orq_billing_api.worker_binding(login_role,login_oid,operator_id,enabled)
select r.rolname,r.oid,o.id,false from pg_catalog.pg_roles r cross join new_operator o
where r.rolname='orq_billing_pilot';

-- Web roles and the broad REST service role must not acquire new ledger
-- access through default privileges. Internal managed administration is
-- not an application identity. All new objects only.
revoke all on schema orq_billing_api,orq_billing_draft from public,anon,authenticated,service_role;
revoke all on all tables in schema orq_billing_api,orq_billing_draft from public,anon,authenticated,service_role;
revoke all on all sequences in schema orq_billing_api,orq_billing_draft from public,anon,authenticated,service_role;
-- API function grants are revoked/granted as their non-admin owner by the generator.
revoke all on all functions in schema orq_billing_draft from public,anon,authenticated,service_role;

-- Abort entire installation if unexpected ACLs or a nonzero activation
-- appears. No reading of existing application rows.
do $$
declare worker_oid oid; n int;
begin
 select oid into strict worker_oid from pg_catalog.pg_roles where rolname='orq_billing_pilot'
 and not rolcanlogin and not rolsuper and not rolbypassrls and not rolcreaterole and not rolcreatedb and not rolreplication;
 if not pg_has_role(worker_oid,'orq_billing_worker','member') then raise exception 'WORKER_MEMBERSHIP_MISSING'; end if;
 if pg_has_role(worker_oid,'orq_billing_fn_owner','member') then raise exception 'WORKER_OWNER_MEMBERSHIP'; end if;
 if (select count(*) from orq_billing_draft.operator where not enabled and paused and day_cap=0 and month_cap=0 and project_cap=0 and issue_cap=0 and execution_cap=0)<>1
 or (select count(*) from orq_billing_api.worker_binding where not enabled and login_oid=worker_oid)<>1
 or exists(select 1 from orq_billing_draft.wallet) or exists(select 1 from orq_billing_draft.price)
 or exists(select 1 from orq_billing_draft.approval) or exists(select 1 from orq_billing_draft.attempt)
 then raise exception 'PILOT_MUST_BE_DISABLED_AND_EMPTY'; end if;
 if has_schema_privilege(worker_oid,'orq_billing_draft','USAGE') or not has_schema_privilege(worker_oid,'orq_billing_api','USAGE') then raise exception 'UNEXPECTED_WORKER_SCHEMA'; end if;
 if exists(select 1 from pg_class c join pg_namespace s on s.oid=c.relnamespace
  where s.nspname not like 'pg_%' and s.nspname<>'information_schema'
  and c.relkind in ('r','p','v','m','f') and has_schema_privilege(worker_oid,s.oid,'USAGE')
  and (has_table_privilege(worker_oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  or has_any_column_privilege(worker_oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) then raise exception 'UNEXPECTED_APP_TABLE_ACCESS'; end if;
 if exists(select 1 from pg_namespace s where s.nspname not like 'pg_%' and s.nspname<>'information_schema' and has_schema_privilege(worker_oid,s.oid,'CREATE')) then raise exception 'UNEXPECTED_SCHEMA_CREATE'; end if;
 if exists(select 1 from pg_proc p join pg_namespace s on s.oid=p.pronamespace
  where s.nspname not like 'pg_%' and s.nspname not in ('information_schema','orq_billing_api')
  and p.prosecdef and has_schema_privilege(worker_oid,s.oid,'USAGE') and has_function_privilege(worker_oid,p.oid,'EXECUTE')) then raise exception 'UNEXPECTED_EXTERNAL_DEFINER'; end if;
 select count(*) into n from pg_proc f join pg_namespace s on s.oid=f.pronamespace
 where s.nspname='orq_billing_api' and has_function_privilege(worker_oid,f.oid,'EXECUTE');
 if n<>6 then raise exception 'UNEXPECTED_API_FUNCTION_COUNT %',n; end if;
 if exists(select 1 from pg_namespace s cross join (values('anon'),('authenticated'),('service_role')) r(rol)
  where s.nspname in ('orq_billing_api','orq_billing_draft') and has_schema_privilege(r.rol,s.oid,'USAGE')) then raise exception 'WEB_ROLE_EXPOSURE'; end if;
 if exists(select 1 from pg_class c join pg_namespace s on s.oid=c.relnamespace
  where s.nspname in ('orq_billing_api','orq_billing_draft') and c.relkind in ('r','p') and not c.relrowsecurity) then raise exception 'RLS_MISSING'; end if;
end$$;
