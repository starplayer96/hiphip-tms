-- Rule from the user (12 Dec 2026): Hip Hip pays TNB only for ROOM-RENTAL units. In whole-unit rentals the tenant
-- pays TNB; those accounts sit in myTNB only so staff can check the balance before move-in and move-out.
-- So a TNB bank payment is matched only against room-rental units' accounts.
create or replace function match_tnb_lines() returns int language plpgsql as $$
declare b record; n int; v_acct text; v_unit int; v_payee int; ig ignored_utility_account; v_snap date; done int := 0; v_other text;
begin
  perform check_role(array['admin','accounts']);
  select id into v_payee from payee where match_keyword = 'TENAGA NASIONAL' limit 1;
  for b in select * from bank_line where status = 'Needs attention' and direction = 'OUT' and unit_id is null
            and upper(description) like '%TENAGA NASIONAL%' loop
    -- 1) room-rental units (Hip Hip pays their TNB)
    select count(distinct u.id), min(u.id), max(s.taken_on), min(s.account) into n, v_unit, v_snap, v_acct
      from tnb_snapshot s join unit u on regexp_replace(coalesce(u.tnb_account, ''), '\D', '', 'g') = s.account
     where u.is_room_rental and s.payable = b.amount and s.payable > 0 and s.taken_on between b.txn_date - 14 and b.txn_date;
    if n = 1 then
      update bank_line set status = 'Waiting for tick', attention_reason = null, category_code = 'bill_paid_for_owner',
             payee_id = coalesce(payee_id, v_payee), unit_id = v_unit, owner_id = (select owner_id from unit where id = v_unit),
             match_note = 'TNB, ' || (select code from unit where id = v_unit) || ' (room rental) by myTNB list of ' || to_char(v_snap, 'DD/MM')
                          || ': account ' || v_acct || ' owed RM' || b.amount
       where id = b.id;
      done := done + 1;
      continue;
    end if;
    continue when n > 1;   -- two room-rental accounts owed the same amount: staff pick
    -- 2) no room-rental account owed this: say which other account did, if exactly one
    select count(distinct s.account), min(s.account), max(s.taken_on) into n, v_acct, v_snap from tnb_snapshot s
     where s.payable = b.amount and s.payable > 0 and s.taken_on between b.txn_date - 14 and b.txn_date;
    continue when n <> 1;
    select * into ig from ignored_utility_account where regexp_replace(account, '\D', '', 'g') = v_acct limit 1;
    select code into v_other from unit where regexp_replace(coalesce(tnb_account, ''), '\D', '', 'g') = v_acct limit 1;
    update bank_line set category_code = null, payee_id = coalesce(payee_id, v_payee),
           attention_reason = case
             when ig.account is not null then 'TNB account ' || v_acct || ' (' || ig.label || ') is not a Hip Hip TMS unit: ' || ig.reason || '. Book it as a company cost or recharge, not to an owner.'
             when v_other is not null then 'TNB account ' || v_acct || ' is ' || v_other || ', where the tenant pays TNB (not a room rental). Check why Hip Hip paid it before booking.'
             else 'TNB account ' || v_acct || ' (' || coalesce((select nickname from tnb_snapshot where account = v_acct and taken_on = v_snap), '?')
                  || ') is not linked to a unit. Check with the team before booking.' end
     where id = b.id;
  end loop;
  return done;
end $$;
