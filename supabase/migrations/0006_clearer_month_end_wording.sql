-- Clearer wording on the month-end check for fees not yet assigned (test report, 12 Dec 2026). Same logic as 0003.
create or replace function month_end_checks(p_period date)
returns table(check_name text, items int, blocking boolean, detail text)
language sql stable as $$
  select 'Bank lines not yet posted', count(*)::int, true, 'Tick or fix every bank line dated in the month'
    from bank_line where month_of(txn_date) = p_period and status <> 'Posted'
  union all
  select 'Units with rent due but no TMS charge', count(distinct m.unit_id)::int, true, 'Run "Post TMS for the month"'
    from rent_due d join tenancy t on t.id = d.tenancy_id join room m on m.id = t.room_id
   where d.period = p_period
     and not exists (select 1 from owner_charge c where c.unit_id = m.unit_id and c.period = p_period and c.kind = 'tms')
     and (select fee from tms_amount(m.unit_id, p_period)) > 0
  union all
  select 'Receipts with fees waiting for Kelly', count(*)::int, true, 'Stamping, agreement, booking, cleaning: Kelly to confirm whether each is owner or Hip Hip income'
    from receipt_line l join fee_type f on f.code = l.fee_code where l.period = p_period and f.income_to = 'to_confirm'
  union all
  select 'Units with activity but no statement', count(*)::int, true, 'Run "Build statements"'
    from unit u where u.managed
     and not exists (select 1 from statement s where s.unit_id = u.id and s.period = p_period)
     and (select (opening <> 0 or total_in <> 0 or total_out <> 0) from unit_month(u.id, p_period))
  union all
  select 'Statements not yet approved', count(*)::int, true, 'Kelly approves each statement'
    from statement where period = p_period and approved_at is null
  union all
  select 'Owners who owe money (minus balance)', count(*)::int, false, 'Carried forward; chase the owner'
    from statement where period = p_period and closing < 0
  union all
  select 'Rent still owed by tenants', count(*)::int, false, 'Shown on the arrears list'
    from v_arrears where period <= p_period
$$;
