-- Repairs / MCW (12 Dec 2026), as Kelly works:
--   * the OWNER approves every repair before work starts (no spending limit);
--   * Hip Hip may add a handling fee (markup), decided case by case;
--   * the MCW invoice to the owner is made BEFORE the contractor is paid;
--   * the contractor is paid by Hip Hip from the client account, or by the owner directly;
--   * a tenant may pay the contractor and deduct it from rent (rule R6, booked on the receipt as tenant_paid_repair).
-- MCW income goes to GL 500-002 (SALES-MAINTENANCE & CLEANING WORK).

create table if not exists repair_job (
  id                bigserial primary key,
  unit_id           int not null references unit(id),
  tenancy_id        text references tenancy(id),
  reported_on       date not null default ((now() at time zone 'Asia/Kuala_Lumpur')::date),
  description       text not null,
  contractor        text,
  cost              numeric(12,2) check (cost >= 0),           -- contractor's price
  markup            numeric(12,2) not null default 0 check (markup >= 0),   -- Hip Hip handling fee, case by case
  payer             text not null default 'hiphip' check (payer in ('hiphip','owner','tenant')),   -- who pays the contractor
  status            text not null default 'reported'
                    check (status in ('reported','waiting_owner','approved','done','invoiced','paid','closed','cancelled')),
  owner_approved_on date,
  approval_note     text,
  done_on           date,
  charge_id         bigint references owner_charge(id),
  mcw_doc           text,
  bank_line_id      bigint references bank_line(id),
  note              text,
  created_by        text not null,
  created_at        timestamptz not null default now()
);
create index if not exists repair_job_unit on repair_job(unit_id);
alter table bank_line add column if not exists repair_job_id bigint references repair_job(id);

alter table repair_job enable row level security;
create policy staff_read   on repair_job for select to authenticated using (is_staff());
create policy staff_insert on repair_job for insert to authenticated with check (staff_role() in ('admin','accounts','cs'));
create policy staff_update on repair_job for update to authenticated using (staff_role() in ('admin','accounts','cs')) with check (staff_role() in ('admin','accounts','cs'));
grant select, insert, update on repair_job to authenticated;
grant usage on sequence repair_job_id_seq to authenticated;
revoke all on repair_job from anon;
create trigger audit_repair_job after insert or update or delete on repair_job for each row execute function audit();

update sql_item set account = '500-002', note = 'MCW: GL 500-002 SALES-MAINTENANCE & CLEANING WORK (Kelly, 12 Dec 2026); item code still to confirm' where kind = 'repair';

-- Invoice the owner (MCW). Amount = handling fee + the contractor price when Hip Hip pays the contractor.
-- When the owner or the tenant pays the contractor, only the handling fee is invoiced (nothing if it is zero).
create or replace function invoice_repair(p_job bigint, p_by text) returns text language plpgsql as $$
declare j repair_job; v_amt numeric; v_doc text; v_today date := (now() at time zone 'Asia/Kuala_Lumpur')::date; v_charge bigint;
begin
  perform check_role(array['admin','accounts']);
  select * into j from repair_job where id = p_job for update;
  if j.id is null then raise exception 'Repair job % not found', p_job; end if;
  if j.status not in ('approved','done') then raise exception 'The owner must approve the repair first (status is %)', j.status; end if;
  if j.owner_approved_on is null then raise exception 'Record when the owner approved it first'; end if;
  if j.cost is null then raise exception 'Enter the contractor price first'; end if;
  v_amt := j.markup + case when j.payer = 'hiphip' then j.cost else 0 end;
  if v_amt <= 0 then
    update repair_job set status = 'closed' where id = j.id;
    return 'Nothing to invoice (owner or tenant pays the contractor, no handling fee). Job closed.';
  end if;
  v_doc := next_doc_no('MCW', v_today);
  insert into owner_charge(unit_id, period, kind, description, amount, doc_no, tenancy_id, created_by)
  values (j.unit_id, month_of(v_today), 'repair',
          'Repair: ' || j.description || case when j.payer <> 'hiphip' then ' (handling fee)' when j.markup > 0 then ' (incl. handling fee)' else '' end,
          v_amt, v_doc, j.tenancy_id, p_by)
  returning id into v_charge;
  update repair_job set charge_id = v_charge, mcw_doc = v_doc,
         status = case when j.payer = 'hiphip' then 'invoiced' else 'closed' end where id = j.id;
  return v_doc;
end $$;

-- Link a bank payment to a job (when the automatic match by unit and amount does not find it).
create or replace function link_repair_payment(p_line bigint, p_job bigint) returns void language plpgsql as $$
declare j repair_job;
begin
  perform check_role(array['admin','accounts']);
  select * into j from repair_job where id = p_job;
  if j.id is null then raise exception 'Repair job % not found', p_job; end if;
  update bank_line set repair_job_id = j.id, category_code = 'repair_paid', unit_id = j.unit_id,
         owner_id = (select owner_id from unit where id = j.unit_id), status = 'Waiting for tick', attention_reason = null,
         match_note = 'Contractor payment for repair job ' || j.id || coalesce(' (' || j.mcw_doc || ')', '')
   where id = p_line and status <> 'Posted';
end $$;

revoke execute on function invoice_repair(bigint, text) from public, anon;
revoke execute on function link_repair_payment(bigint, bigint) from public, anon;
grant execute on function invoice_repair(bigint, text) to authenticated, service_role;
grant execute on function link_repair_payment(bigint, bigint) to authenticated, service_role;

-- Tick: same as 0003, plus the repair-job check above the posting branches.
create or replace function tick_bank_line(p_line bigint, p_by text) returns text
language plpgsql as $$
declare
  b bank_line; v_job repair_job; n int; v_jid bigint; v_rcpt bigint; v_doc text; v_left numeric; d record; v_per date; s statement; v_kind text; v_prefix text;
begin
  perform check_role(array['admin','accounts']);
  select * into b from bank_line where id = p_line for update;
  if b.id is null then raise exception 'Bank line % not found', p_line; end if;
  if b.status = 'Posted' then raise exception 'Already posted (%).', b.posted_doc; end if;
  if b.category_code is null then raise exception 'Choose a category before ticking'; end if;          -- C3
  if b.category_code in ('agent_remittance','owner_money_in') then
    raise exception 'Use the receipt screen to split this line (gross, agent fee, other fees).';
  end if;
  if (select owner_side from category where code = b.category_code) and b.unit_id is null then
    raise exception 'Choose the unit before ticking';
  end if;
  v_per := month_of(b.txn_date);

  -- Repairs (0010): a contractor payment for a job already invoiced to the owner (MCW) must not charge the owner again.
  if b.category_code = 'repair_paid' then
    v_jid := b.repair_job_id;
    if v_jid is null and b.unit_id is not null then
      select count(*), min(id) into n, v_jid from repair_job
       where unit_id = b.unit_id and status = 'invoiced' and payer = 'hiphip' and cost = b.amount;
      if n <> 1 then v_jid := null; end if;
    end if;
    if v_jid is not null then
      select * into v_job from repair_job where id = v_jid for update;
      if v_job.status <> 'invoiced' then
        raise exception 'Repair job % is "%": invoice the owner on the Repairs page before paying the contractor', v_job.id, v_job.status;
      end if;
    end if;
  end if;

  if b.category_code = 'rent_received' then
    if b.tenancy_id is null then raise exception 'Choose the tenancy this rent is for'; end if;
    v_doc := next_doc_no('OR', b.txn_date);
    insert into receipt(bank_line_id, unit_id, tenancy_id, received_on, total, payer_name, doc_no, created_by)
    values (b.id, b.unit_id, b.tenancy_id, b.txn_date, b.amount,
            coalesce((select tn.full_name from tenancy t join tenant tn on tn.id = t.tenant_id where t.id = b.tenancy_id), b.description),
            v_doc, p_by) returning id into v_rcpt;
    -- clear the oldest unpaid month first; the money shows on the statement in the month it arrived
    v_left := b.amount;
    for d in select a.* , rd.id as rd_id from v_arrears a join rent_due rd on rd.tenancy_id = a.tenancy_id and rd.period = a.period
             where a.tenancy_id = b.tenancy_id and a.period <= v_per order by a.period loop
      exit when v_left <= 0;
      insert into receipt_line(receipt_id, fee_code, amount, period, rent_due_id, note)
      values (v_rcpt, 'rent', least(v_left, d.owed), v_per, d.rd_id, to_char(d.period, 'Mon YY'));
      v_left := v_left - least(v_left, d.owed);
    end loop;
    if v_left > 0 then
      raise exception 'RM% more than the rent owed on % up to %. Split it on the receipt screen (advance rent, deposit or other fee).',
        v_left, b.tenancy_id, to_char(v_per, 'Mon YYYY');
    end if;

  elsif b.category_code = 'deposit_received' then
    if b.tenancy_id is null then raise exception 'Choose the tenancy this deposit is for'; end if;
    v_doc := next_doc_no('OR', b.txn_date);
    insert into receipt(bank_line_id, unit_id, tenancy_id, received_on, total, payer_name, doc_no, created_by)
    values (b.id, b.unit_id, b.tenancy_id, b.txn_date, b.amount, b.description, v_doc, p_by) returning id into v_rcpt;
    -- one transfer for both deposits is split into the two; anything else goes to security deposit
    insert into receipt_line(receipt_id, fee_code, amount, period, note)
    select v_rcpt, x.fee, x.amt, v_per, 'Deposit received'
      from tenancy t, lateral (values
        ('security_deposit', case when b.amount = t.security_deposit + t.utility_deposit and t.utility_deposit > 0 then t.security_deposit
                                  when b.amount = t.utility_deposit and b.amount <> t.security_deposit then 0 else b.amount end),
        ('utility_deposit',  case when b.amount = t.security_deposit + t.utility_deposit and t.utility_deposit > 0 then t.utility_deposit
                                  when b.amount = t.utility_deposit and b.amount <> t.security_deposit then b.amount else 0 end)) x(fee, amt)
     where t.id = b.tenancy_id and x.amt > 0;
    -- R5: deposits are held, never owner income
    insert into deposit_movement(tenancy_id, kind, amount, moved_on, receipt_line_id, note)
    select b.tenancy_id, case fee_code when 'utility_deposit' then 'utility' else 'security' end, amount, b.txn_date, id, v_doc
      from receipt_line where receipt_id = v_rcpt;

  elsif b.category_code = 'repair_paid' and v_job.id is not null then
    -- the owner was already invoiced (MCW) for this job: this is only the contractor payment
    v_doc := v_job.mcw_doc;
    update repair_job set status = 'paid', bank_line_id = b.id where id = v_job.id;
    update bank_line set repair_job_id = v_job.id where id = b.id;

  elsif b.category_code in ('bill_paid_for_owner','maintenance','repair_paid') then
    v_kind   := case b.category_code when 'bill_paid_for_owner' then 'utility' when 'maintenance' then 'maintenance' else 'repair' end;
    v_prefix := case b.category_code when 'repair_paid' then 'MCW' else 'DNRE' end;
    v_doc := next_doc_no(v_prefix, b.txn_date);
    insert into owner_charge(unit_id, period, kind, description, amount, doc_no, bank_line_id, created_by)
    values (b.unit_id, v_per, v_kind,
            -- never the raw bank text on an owner statement (it can carry names and account numbers)
            coalesce(b.note, (select name || case when b.category_code = 'bill_paid_for_owner' then ' bill paid' else '' end from payee where id = b.payee_id),
                     (select name from category where code = b.category_code)),
            b.amount, v_doc, b.id, p_by);

  elsif b.category_code = 'owner_payout' then
    -- R9: paid once, only against the approved statement for that month
    select * into s from statement where unit_id = b.unit_id
       and period = coalesce(b.for_period, (v_per - interval '1 month')::date);
    if s.id is null or s.approved_at is null then
      raise exception 'No approved statement for % %: approve it before ticking the payout',
        (select code from unit where id = b.unit_id), to_char(coalesce(b.for_period, (v_per - interval '1 month')::date), 'Mon YYYY');
    end if;
    if s.payout <> b.amount then
      raise exception 'Bank paid RM% but the approved statement says RM%', b.amount, s.payout;
    end if;
    v_doc := next_doc_no('PV', b.txn_date);
    insert into payout(unit_id, period, amount, bank_line_id, doc_no) values (b.unit_id, s.period, b.amount, b.id, v_doc);

  elsif b.category_code = 'deposit_refund' then
    if b.tenancy_id is null then raise exception 'Choose the tenancy this refund is for'; end if;
    if (select coalesce(sum(amount),0) from deposit_movement where tenancy_id = b.tenancy_id) < b.amount then
      raise exception 'Refund is more than the deposit held for %', b.tenancy_id;
    end if;
    v_doc := next_doc_no('RF', b.txn_date);
    insert into deposit_movement(tenancy_id, kind, amount, moved_on, note) values (b.tenancy_id, 'security', -b.amount, b.txn_date, v_doc);

  elsif b.category_code = 'other' and coalesce(trim(b.note),'') = '' then
    raise exception 'Other needs a reason';
  end if;
  -- company-side categories (referral fee, loan, staff claim, bank charge, other) post to SQL Account at export, nothing to add here

  -- the SQL Account payment document: the receipt / payout / refund number, or a new PV / OR for bills and company costs
  update bank_line set status = 'Posted', ticked_by = p_by, ticked_at = now(), posted_doc = v_doc, attention_reason = null,
         sql_doc = case when v_doc ~ '^(OR|PV|RF)' then v_doc else next_doc_no(case b.direction when 'IN' then 'OR' else 'PV' end, b.txn_date) end
   where id = p_line;
  return coalesce(v_doc, 'Posted');
end $$;
