-- myTNB account list (12 Dec 2026). Public Bank shows TNB payments only as "TENAGA NASIONAL BERHAD" with no
-- account number, and myTNB has no payment export. Its "Manage Account" list does export: account number,
-- nickname and Total Payable per account. Staff download it on the day they pay TNB, BEFORE paying; each TNB
-- bank payment of exactly one account's Total Payable is then matched to that account, and so to the unit.

create table if not exists tnb_snapshot (
  account      text not null,
  taken_on     date not null,
  nickname     text,
  payable      numeric(12,2) not null,
  imported_by  text,
  imported_at  timestamptz not null default now(),
  primary key (account, taken_on)
);
alter table tnb_snapshot enable row level security;
create policy staff_read      on tnb_snapshot for select to authenticated using (is_staff());
create policy accounts_insert on tnb_snapshot for insert to authenticated with check (staff_role() in ('admin','accounts'));
create policy accounts_update on tnb_snapshot for update to authenticated using (staff_role() in ('admin','accounts')) with check (staff_role() in ('admin','accounts'));
grant select, insert, update on tnb_snapshot to authenticated;

-- Match TNB bank lines still waiting for a unit. A line matches when exactly one account had a Total Payable equal
-- to the payment in a list taken on the payment day or up to 14 days before it.
create or replace function match_tnb_lines() returns int language plpgsql as $$
declare b record; n int; v_acct text; v_unit int; v_payee int; ig ignored_utility_account; v_snap date; done int := 0;
begin
  perform check_role(array['admin','accounts']);
  select id into v_payee from payee where match_keyword = 'TENAGA NASIONAL' limit 1;
  for b in select * from bank_line where status = 'Needs attention' and direction = 'OUT' and unit_id is null
            and upper(description) like '%TENAGA NASIONAL%' loop
    select count(distinct s.account), min(s.account), max(s.taken_on) into n, v_acct, v_snap from tnb_snapshot s
     where s.payable = b.amount and s.payable > 0 and s.taken_on between b.txn_date - 14 and b.txn_date;
    continue when n <> 1;
    select id into v_unit from unit where regexp_replace(coalesce(tnb_account, ''), '\D', '', 'g') = v_acct limit 1;
    if v_unit is not null then
      update bank_line set status = 'Waiting for tick', attention_reason = null, category_code = 'bill_paid_for_owner',
             payee_id = coalesce(payee_id, v_payee), unit_id = v_unit, owner_id = (select owner_id from unit where id = v_unit),
             match_note = 'TNB, ' || (select code from unit where id = v_unit) || ' by myTNB list of ' || to_char(v_snap, 'DD/MM')
                          || ': account ' || v_acct || ' owed RM' || b.amount
       where id = b.id;
      done := done + 1;
    else
      select * into ig from ignored_utility_account where regexp_replace(account, '\D', '', 'g') = v_acct limit 1;
      update bank_line set category_code = null, payee_id = coalesce(payee_id, v_payee),
             attention_reason = case when ig.account is not null
               then 'TNB account ' || v_acct || ' (' || ig.label || ') is not a Hip Hip TMS unit: ' || ig.reason || '. Book it as a company cost or recharge, not to an owner.'
               else 'TNB account ' || v_acct || ' (' || coalesce((select nickname from tnb_snapshot where account = v_acct and taken_on = v_snap), '?')
                    || ') is not linked to a unit yet. Add its TNB account on the unit, or book it as a company cost.' end
       where id = b.id;
    end if;
  end loop;
  return done;
end $$;

-- Save one myTNB list (rows: [{account, nickname, payable}]) and match. Returns accounts saved and lines matched.
create or replace function import_tnb_list(p_taken date, p_by text, p_rows jsonb) returns table(saved int, matched int)
language plpgsql as $$
declare n int;
begin
  perform check_role(array['admin','accounts']);
  insert into tnb_snapshot(account, taken_on, nickname, payable, imported_by)
  select r->>'account', p_taken, r->>'nickname', (r->>'payable')::numeric, p_by from jsonb_array_elements(p_rows) r
  on conflict (account, taken_on) do update set nickname = excluded.nickname, payable = excluded.payable,
                                               imported_by = excluded.imported_by, imported_at = now();
  get diagnostics n = row_count;
  return query select n, match_tnb_lines();
end $$;

revoke all on tnb_snapshot from anon;
revoke execute on function match_tnb_lines() from public, anon;
revoke execute on function import_tnb_list(date, text, jsonb) from public, anon;
grant execute on function match_tnb_lines() to authenticated, service_role;
grant execute on function import_tnb_list(date, text, jsonb) to authenticated, service_role;
