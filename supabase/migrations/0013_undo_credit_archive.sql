-- 0013 (12 Dec 2026, user asked): undo a ticked bank line, credit notes, archive / delete units and owners.

-- ---------------------------------------------------------------------------
-- Cancelled document numbers. RULE: a number is never reused, so an undone OR / PV / MCW / DNRE is kept here
-- with the reason, and the next tick makes a NEW number.
-- ---------------------------------------------------------------------------
create table if not exists doc_void (
  id          bigserial primary key,
  doc_no      text not null,
  doc_kind    text not null,             -- receipt, charge, payout, refund, sql
  amount      numeric(12,2),
  unit_id     int references unit(id),
  bank_line_id bigint references bank_line(id),
  reason      text not null check (length(trim(reason)) > 0),
  voided_by   text not null,
  voided_at   timestamptz not null default now()
);
create index if not exists doc_void_line on doc_void(bank_line_id);
alter table doc_void enable row level security;
create policy staff_read on doc_void for select to authenticated using (is_staff());
grant select on doc_void to authenticated;
revoke all on doc_void from anon;
create trigger audit_doc_void after insert or update or delete on doc_void for each row execute function audit();

-- Undo a ticked bank line in a month that is still open. Everything the tick made is removed
-- (receipt and its lines, deposit movements, owner charge, payout, deposit refund); the numbers go to doc_void.
-- A closed month cannot be undone: use a credit note in the current month instead.
create or replace function undo_bank_line(p_line bigint, p_reason text, p_by text) returns text
language plpgsql security definer set search_path = public as $$
declare b bank_line; v_per date; v_units int[]; v_bad text; v_n int := 0;
begin
  perform check_role(array['admin','accounts']);
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for the undo'; end if;
  select * into b from bank_line where id = p_line for update;
  if b.id is null then raise exception 'Bank line % not found', p_line; end if;
  if b.status <> 'Posted' then raise exception 'This line is not ticked yet, nothing to undo'; end if;
  v_per := month_of(b.txn_date);
  if exists (select 1 from month_lock where period >= v_per) then
    raise exception '% is closed. Use a credit note in the current month instead (unit page > Charges).', to_char(v_per, 'Mon YYYY');
  end if;

  if exists (select 1 from owner_charge cn join owner_charge c on c.id = cn.credit_of where c.bank_line_id = b.id) then
    raise exception 'A credit note was already given against this charge. Use another credit note instead of an undo.';
  end if;

  -- units whose statement would change
  select array_agg(distinct x) into v_units from (
    select unit_id x from receipt where bank_line_id = b.id
    union select unit_id from owner_charge where bank_line_id = b.id
    union select unit_id from payout where bank_line_id = b.id
    union select b.unit_id where b.unit_id is not null) s;
  select string_agg(u.code || ' ' || to_char(st.period, 'Mon YYYY'), ', ') into v_bad
    from statement st join unit u on u.id = st.unit_id
   where st.unit_id = any(coalesce(v_units, '{}')) and st.approved_at is not null
     and st.period >= v_per and not exists (select 1 from payout p where p.bank_line_id = b.id and p.unit_id = st.unit_id and p.period = st.period);
  if v_bad is not null then
    raise exception 'The statement for % is already approved. Use a credit note instead, or ask an admin.', v_bad;
  end if;

  -- keep every number that is being cancelled
  insert into doc_void(doc_no, doc_kind, amount, unit_id, bank_line_id, reason, voided_by)
  select doc_no, 'receipt', total, unit_id, b.id, p_reason, p_by from receipt where bank_line_id = b.id and doc_no is not null
  union all select doc_no, 'charge', amount, unit_id, b.id, p_reason, p_by from owner_charge where bank_line_id = b.id and doc_no is not null
  union all select doc_no, 'payout', amount, unit_id, b.id, p_reason, p_by from payout where bank_line_id = b.id and doc_no is not null;
  if b.category_code = 'deposit_refund' and b.posted_doc is not null then
    insert into doc_void(doc_no, doc_kind, amount, unit_id, bank_line_id, reason, voided_by) values (b.posted_doc, 'refund', b.amount, b.unit_id, b.id, p_reason, p_by);
  end if;
  if b.sql_doc is not null and b.sql_doc is distinct from b.posted_doc then
    insert into doc_void(doc_no, doc_kind, amount, unit_id, bank_line_id, reason, voided_by) values (b.sql_doc, 'sql', b.amount, b.unit_id, b.id, p_reason, p_by);
  end if;

  delete from deposit_movement where receipt_line_id in (select l.id from receipt_line l join receipt r on r.id = l.receipt_id where r.bank_line_id = b.id);
  if b.category_code = 'deposit_refund' then
    delete from deposit_movement where tenancy_id = b.tenancy_id and receipt_line_id is null and amount = -b.amount and note = b.posted_doc;
  end if;
  delete from receipt_line where receipt_id in (select id from receipt where bank_line_id = b.id);
  delete from receipt where bank_line_id = b.id;
  delete from owner_charge where bank_line_id = b.id;
  delete from payout where bank_line_id = b.id;
  update repair_job set status = 'invoiced', bank_line_id = null where bank_line_id = b.id and status = 'paid';
  -- draft statements for those units are now out of date: remove them so they are rebuilt
  delete from statement where unit_id = any(coalesce(v_units, '{}')) and period >= v_per and approved_at is null;
  get diagnostics v_n = row_count;

  update bank_line set status = 'Waiting for tick', posted_doc = null, sql_doc = null, ticked_by = null, ticked_at = null,
         note = concat_ws(' | ', nullif(note, ''), 'Undone ' || to_char(now() at time zone 'Asia/Kuala_Lumpur', 'DD/MM/YY') || ' by ' || p_by || ': ' || p_reason)
   where id = b.id;
  return 'Undone. ' || coalesce(b.posted_doc, 'The posting') || ' is cancelled (number kept, not reused). The line is back in "Waiting for tick".'
         || case when v_n > 0 then ' Rebuild statements for this month.' else '' end;
end $$;
revoke execute on function undo_bank_line(bigint, text, text) from public, anon;
grant execute on function undo_bank_line(bigint, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Credit notes: give back all or part of an owner charge (TMS, MCW, DNRE, ACOM ...), in the current open month.
-- Works for charges in closed months too, because the credit note itself is dated this month.
-- ---------------------------------------------------------------------------
alter table owner_charge drop constraint if exists owner_charge_kind_check;
alter table owner_charge add constraint owner_charge_kind_check check (kind in ('tms','maintenance','utility','repair','tenant_paid_repair','agent_fee',
  'cleaning','quit_rent','assessment','insurance','adjustment','other','credit_note'));
alter table owner_charge add column if not exists credit_of bigint references owner_charge(id);
alter table owner_charge drop constraint if exists owner_charge_credit_check;
alter table owner_charge add constraint owner_charge_credit_check check (kind <> 'credit_note' or (credit_of is not null and amount < 0 and reason is not null));
create index if not exists owner_charge_credit_of on owner_charge(credit_of);
insert into doc_series(doc_type, format, note) values ('CN', 'CN-{YYMM}-{NNN}', 'Credit note to owner (gives back all or part of a charge)')
  on conflict (doc_type) do nothing;
insert into sql_item(kind, item_code, account, header_text, doc_day, confirmed, note)
  values ('credit_note', null, null, 'CREDIT NOTE', 28, false, 'Enter in SQL Account as a Customer Credit Note against the original invoice; format to confirm with Kelly')
  on conflict (kind) do nothing;

create or replace function credit_note(p_charge bigint, p_amount numeric, p_reason text, p_by text) returns text
language plpgsql security definer set search_path = public as $$
declare c owner_charge; v_left numeric; v_today date := (now() at time zone 'Asia/Kuala_Lumpur')::date; v_per date; v_doc text;
begin
  perform check_role(array['admin','accounts']);
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for the credit note'; end if;
  select * into c from owner_charge where id = p_charge;
  if c.id is null then raise exception 'Charge % not found', p_charge; end if;
  if c.kind in ('credit_note','adjustment') or c.amount <= 0 then raise exception 'Only a charge to the owner can get a credit note'; end if;
  v_left := c.amount + coalesce((select sum(amount) from owner_charge where credit_of = c.id), 0);
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount to give back'; end if;
  if p_amount > v_left then raise exception 'Only RM% of % is left to credit', v_left, coalesce(c.doc_no, 'this charge'); end if;
  v_per := month_of(v_today);
  if exists (select 1 from month_lock where period >= v_per) then raise exception '% is closed', to_char(v_per, 'Mon YYYY'); end if;
  v_doc := next_doc_no('CN', v_today);
  insert into owner_charge(unit_id, period, kind, description, amount, doc_no, tenancy_id, reason, credit_of, created_by)
  values (c.unit_id, v_per, 'credit_note', 'Credit note for ' || coalesce(c.doc_no, c.description) || ': ' || p_reason,
          -p_amount, v_doc, c.tenancy_id, p_reason, c.id, p_by);
  return v_doc;
end $$;
revoke execute on function credit_note(bigint, numeric, text, text) from public, anon;
grant execute on function credit_note(bigint, numeric, text, text) to authenticated, service_role;

-- On the owner statement a credit note is money IN (given back), not a negative charge.
create or replace function statement_lines(p_unit int, p_period date)
returns table(line_date date, doc_no text, description text, money_in numeric, money_out numeric)
language sql stable as $$
  select r.received_on, r.doc_no,
         f.name || ' · ' || m.label || coalesce(' · ' || l.note, ''),
         l.amount, null::numeric
    from receipt_line l join receipt r on r.id = l.receipt_id join fee_type f on f.code = l.fee_code
    left join tenancy t on t.id = r.tenancy_id left join room m on m.id = t.room_id
   where r.unit_id = p_unit and l.period = p_period and f.income_to = 'owner_account'
  union all
  select coalesce((select txn_date from bank_line where id = c.bank_line_id), (p_period + interval '1 month' - interval '1 day')::date),
         c.doc_no, c.description,
         case when c.amount < 0 then -c.amount end,
         case when c.amount >= 0 then c.amount end
    from owner_charge c where c.unit_id = p_unit and c.period = p_period
  order by 1, 2
$$;

-- ---------------------------------------------------------------------------
-- Units and owners that leave Hip Hip TMS: archive (history kept). Delete only when nothing was ever recorded.
-- ---------------------------------------------------------------------------
alter table unit add column if not exists archived_on date;
alter table owner add column if not exists archived_on date;

create or replace function unit_has_history(p_unit int) returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from room m join tenancy t on t.room_id = m.id where m.unit_id = p_unit)
      or exists (select 1 from owner_charge where unit_id = p_unit)
      or exists (select 1 from receipt where unit_id = p_unit)
      or exists (select 1 from bank_line where unit_id = p_unit)
      or exists (select 1 from statement where unit_id = p_unit)
      or exists (select 1 from payout where unit_id = p_unit)
      or exists (select 1 from repair_job where unit_id = p_unit)
      or exists (select 1 from opening_balance where unit_id = p_unit)
$$;

create or replace function delete_unit(p_unit int) returns void
language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  perform check_role(array['admin']);
  select code into v_code from unit where id = p_unit;
  if v_code is null then raise exception 'Unit not found'; end if;
  if unit_has_history(p_unit) then
    raise exception '% has tenancies, money or statements on record, so it can only be removed from TMS (archived), not deleted', v_code;
  end if;
  update payer_alias set unit_id = null where unit_id = p_unit;
  delete from tms_rule where unit_id = p_unit;
  delete from room where unit_id = p_unit;
  delete from unit where id = p_unit;
end $$;

create or replace function delete_owner(p_owner int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform check_role(array['admin']);
  if exists (select 1 from unit where owner_id = p_owner) then
    raise exception 'This owner still has units. Move or delete the units first, or archive the owner';
  end if;
  delete from owner_private where owner_id = p_owner;
  delete from owner where id = p_owner;
end $$;
revoke execute on function delete_unit(int), delete_owner(int), unit_has_history(int) from public, anon;
grant execute on function delete_unit(int), delete_owner(int), unit_has_history(int) to authenticated, service_role;

-- Bank page search (description, reference, payer, unit, document number or amount)
create or replace view v_bank_queue with (security_invoker = true) as
select b.id, b.txn_date, b.description, b.reference, b.direction, b.amount, b.status, b.attention_reason, b.match_note,
       b.category_code, c.name as category_name, b.unit_id, u.code as unit_code, b.tenancy_id, b.for_period,
       b.posted_doc, b.note, b.ticked_by, b.ticked_at, b.payer_name,
       lower(concat_ws(' ', b.description, b.reference, b.payer_name, u.code, b.tenancy_id, b.posted_doc, b.sql_doc, b.note, to_char(b.amount, 'FM999999990.00'))) as search_text
  from bank_line b left join category c on c.code = b.category_code left join unit u on u.id = b.unit_id;
