-- Hip Hip TMS: who can see and do what, on Supabase.
-- Only people listed in app_user (and active) can read anything. Sign-in is by email link (Supabase Auth).
-- Money changes go through the functions in 0003 (tick, split, TMS, statements, close); staff screens never
-- write to the money tables directly.
--   admin    = Kelly / Michelle: everything, including approving statements and closing the month
--   accounts = bank import, matching, ticking, receipts, TMS, building statements
--   cs, site = read only in Stage 1
-- Requires Supabase's auth schema (auth.jwt()).

create or replace function staff_role() returns text
language sql stable security definer set search_path = public as $$
  select role from app_user where active and lower(email) = lower(coalesce(auth.jwt()->>'email',''))
$$;

create or replace function is_staff() returns boolean
language sql stable as $$ select staff_role() is not null $$;

-- The real role check used by the 0003 functions. Calls from the service key (no signed-in user) are allowed:
-- that is only the server-side import script.
create or replace function check_role(p_roles text[]) returns void
language plpgsql stable security definer set search_path = public as $$
declare r text;
begin
  if auth.jwt() is null or coalesce(auth.jwt()->>'role','') = 'service_role' then return; end if;
  r := staff_role();
  if r is null then raise exception 'You are not on the Hip Hip staff list'; end if;
  if not (r = any(p_roles)) then raise exception 'Your role (%) cannot do this. Ask Kelly.', r; end if;
end $$;

-- The audit trigger must always be able to write, whoever made the change.
alter function audit() security definer set search_path = public;

-- Row level security on every table
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Read: any active staff member, except the private tables and the audit log
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public'
            and tablename not in ('owner_private','tenant_private','audit_log') loop
    execute format('create policy staff_read on %I for select to authenticated using (is_staff())', t);
  end loop;
end $$;
create policy admin_read on owner_private  for select to authenticated using (staff_role() = 'admin');
create policy admin_read on tenant_private for select to authenticated using (staff_role() = 'admin');
create policy admin_read on audit_log      for select to authenticated using (staff_role() = 'admin');

-- Write: the 0003 functions run as the signed-in user, so admin and accounts may insert/update the tables
-- those functions touch. No delete for anyone (C1, C5): mistakes are corrected with adjustments.
do $$ declare t text; begin
  foreach t in array array['bank_import','bank_line','receipt','receipt_line','owner_charge','payout','deposit_movement',
                           'statement','month_lock','doc_counter','rent_due','payer_alias'] loop
    execute format('create policy accounts_insert on %I for insert to authenticated with check (staff_role() in (''admin'',''accounts''))', t);
    execute format('create policy accounts_update on %I for update to authenticated using (staff_role() in (''admin'',''accounts'')) with check (staff_role() in (''admin'',''accounts''))', t);
  end loop;
end $$;

-- Set-up data (owners, units, tenancies, TMS rules, fees, payees): admin only
do $$ declare t text; begin
  foreach t in array array['owner','owner_private','unit','room','tenant','tenant_private','agent','tenancy','tms_rule',
                           'fee_type','category','payee','opening_balance','app_user','app_setting','project',
                           'ignored_utility_account','sql_item','sql_gl_map','sql_supplier','sql_loan'] loop
    execute format('create policy admin_insert on %I for insert to authenticated with check (staff_role() = ''admin'')', t);
    execute format('create policy admin_update on %I for update to authenticated using (staff_role() = ''admin'') with check (staff_role() = ''admin'')', t);
  end loop;
end $$;

-- Nobody signed out sees anything
revoke all on all tables in schema public from anon;
revoke execute on all functions in schema public from anon;

-- Views run with the caller's rights so the policies above apply to them too (PostgreSQL 15+)
alter view v_arrears       set (security_invoker = on);
alter view v_bank_queue    set (security_invoker = on);
alter view v_deposits_held set (security_invoker = on);
