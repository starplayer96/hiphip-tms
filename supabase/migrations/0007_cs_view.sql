-- Customer Service work (12 Dec 2026): CS can add and edit tenancies and tenant contacts, log reminders
-- and enquiries, and pause reminders for a tenancy. CS still cannot post money, export or close months.

-- Tenant contacts: CS sees them (they chase rent); accounts still does not.
create policy cs_read on tenant_private for select to authenticated using (staff_role() = 'cs');

-- Tenancies and tenants: CS can add and edit (admin already can). No delete for anyone.
do $$ declare t text; begin
  foreach t in array array['tenant','tenant_private','tenancy'] loop
    execute format('create policy cs_insert on %I for insert to authenticated with check (staff_role() = ''cs'')', t);
    execute format('create policy cs_update on %I for update to authenticated using (staff_role() = ''cs'') with check (staff_role() = ''cs'')', t);
  end loop;
end $$;

-- Reminder pause per tenancy (manual now; the WhatsApp sender will respect it later).
alter table tenancy add column if not exists reminders_paused boolean not null default false,
                    add column if not exists reminder_pause_note text;

-- Contact log: every reminder sent, enquiry or promise to pay, per tenancy.
create table if not exists contact_log (
  id           bigserial primary key,
  tenancy_id   text not null references tenancy(id),
  kind         text not null check (kind in ('reminder','enquiry','promise','note')),
  channel      text not null default 'whatsapp' check (channel in ('whatsapp','call','sms','email','visit','other')),
  note         text,
  follow_up_on date,
  logged_by    text not null,
  logged_at    timestamptz not null default now()
);
create index if not exists contact_log_tenancy on contact_log(tenancy_id);
alter table contact_log enable row level security;
create policy staff_read   on contact_log for select to authenticated using (is_staff());
create policy staff_insert on contact_log for insert to authenticated with check (is_staff());
grant select, insert on contact_log to authenticated;
grant usage on sequence contact_log_id_seq to authenticated;
create trigger audit_contact_log after insert or update or delete on contact_log for each row execute function audit();

-- Adding a tenancy after go-live creates its rent-due lines straight away, whoever adds it (CS cannot write rent_due directly).
alter function generate_rent_due_from(text, date, date) security definer set search_path = public;
revoke execute on function generate_rent_due_from(text, date, date) from public, anon;
grant execute on function generate_rent_due_from(text, date, date) to authenticated, service_role;
revoke all on contact_log from anon;
revoke all on sequence contact_log_id_seq from anon;
