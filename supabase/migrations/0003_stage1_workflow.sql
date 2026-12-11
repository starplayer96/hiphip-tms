-- Hip Hip TMS: Stage 1 workflow (bank import, matching, tick-to-post, receipts, statements, month-end).
-- Builds on 0001_core.sql and 0002_reference_data.sql. Rules referenced (R1..R9, C1..C8) are in docs/RULES.md.
-- Every function here is called by the staff app through Supabase RPC; the screens hold no money logic of their own.

-- ---------------------------------------------------------------------------
-- Extra columns needed by the screens
-- ---------------------------------------------------------------------------
alter table bank_line add column tenancy_id  text references tenancy(id);   -- which tenancy a rent / deposit line pays
alter table bank_line add column agent_id    int  references agent(id);     -- agent remittance
alter table bank_line add column for_period  date check (for_period is null or extract(day from for_period) = 1); -- payout: which statement month
alter table bank_line add column posted_doc  text;                           -- the document number made when it was ticked
alter table bank_line add column match_note  text;                           -- why the matcher suggested this
alter table bank_line add column payer_name  text;                           -- the other party, as the bank shows it

create index on bank_line(status);
create index on receipt(unit_id, received_on);

-- ---------------------------------------------------------------------------
-- Role check. Here it allows everything (tests, server scripts); 0004_supabase_access.sql replaces it
-- with the real check against app_user when the database runs on Supabase.
-- ---------------------------------------------------------------------------
create or replace function check_role(p_roles text[]) returns void language plpgsql as $$
begin
  return;
end $$;

-- ---------------------------------------------------------------------------
-- Month helper
-- ---------------------------------------------------------------------------
create or replace function month_of(d date) returns date language sql immutable as $$
  select date_trunc('month', d)::date
$$;

-- ---------------------------------------------------------------------------
-- 1. Bank import
-- p_rows: JSON array of {txn_date, description, reference, direction, amount, running_balance}
-- (the app turns the Public Bank CSV into this; see web/lib/bank-file.mjs).
-- C2: a line already imported is skipped, not doubled.
-- ---------------------------------------------------------------------------
create or replace function import_bank_lines(p_file text, p_by text, p_rows jsonb)
returns table(import_id int, added int, skipped int)
language plpgsql as $$
declare v_import int; v_added int := 0; v_total int; r jsonb; k text;
begin
  perform check_role(array['admin','accounts']);
  v_total := jsonb_array_length(p_rows);
  insert into bank_import(file_name, imported_by, row_count) values (p_file, p_by, v_total) returning id into v_import;
  for r in select * from jsonb_array_elements(p_rows) loop
    -- running balance is part of the key so two identical transfers on one day both count
    k := concat_ws('|', r->>'txn_date', r->>'amount', r->>'direction', upper(trim(r->>'description')),
                   coalesce(r->>'reference',''), coalesce(r->>'running_balance',''));
    insert into bank_line(import_id, txn_date, description, reference, direction, amount, running_balance, dedupe_key, payer_name)
    values (v_import, (r->>'txn_date')::date, trim(r->>'description'), nullif(trim(r->>'reference'),''),
            r->>'direction', (r->>'amount')::numeric, nullif(r->>'running_balance','')::numeric, k, nullif(trim(r->>'payer'),''))
    on conflict (dedupe_key) do nothing;
    if found then v_added := v_added + 1; end if;
  end loop;
  perform auto_match(id) from bank_line where bank_line.import_id = v_import;
  return query select v_import, v_added, v_total - v_added;
end $$;

-- ---------------------------------------------------------------------------
-- Answers from the data check (Dec 2026): SQL Account codes are per unit, units can be left out,
-- tenancies can run on past their end date, some utility accounts are not Hip Hip's to track.
-- ---------------------------------------------------------------------------
-- SQL Account gives most units their own 300- code, so one owner can have several (R8 now reads: one UNIT = one 300- code;
-- a few codes cover several units, e.g. one code for three Almas units).
alter table unit add column sql_code  text check (sql_code  ~ '^300-[A-Z0-9]+$');
alter table unit add column rent_code text check (rent_code ~ '^305-[A-Z0-9]+$');
alter table owner drop constraint if exists owner_sql_code_key;
alter table owner drop constraint if exists owner_rent_code_key;
alter table unit add column excluded_reason text;   -- e.g. director unit, owned by Hip Hip, managed under Hooray
alter table tenancy add column holdover_since date;  -- past the agreement end date and still paying: treated as running

-- Utility accounts in the myTNB portal that are not Hip Hip TMS units (staff hostels, directors' own units …)
create table ignored_utility_account (
  account  text primary key,
  label    text not null,
  reason   text not null
);

-- Payers confirmed by staff: a name as the bank shows it, and the unit / tenancy / category it pays for.
-- unit_text keeps the answer as typed when the unit is not in the database yet.
create table payer_alias (
  id            serial primary key,
  payer         text not null,                       -- as on the bank line, e.g. 'SHOBANA A/P SELVAM'
  note_hint     text,                                -- only when the bank note contains this (one payer, several units)
  category_code text not null default 'rent_received' references category(code),
  unit_id       int references unit(id),
  room_label    text,
  tenancy_id    text references tenancy(id),
  unit_text     text,
  source        text not null,
  unique (payer, note_hint)
);

-- Tenancies that count as running on a date (holdovers count; move-outs don't)
create or replace function tenancy_running(t tenancy, p_on date) returns boolean language sql stable as $$
  select (t.start_date is null or t.start_date <= p_on + 31)
     and (t.actual_move_out is null or t.actual_move_out >= p_on - 62)
     and (t.holdover_since is not null or coalesce(t.end_date, 'infinity'::date) >= p_on - 62)
$$;

-- ---------------------------------------------------------------------------
-- Public Bank: reference data for matching (company costs, refunds, utilities)
-- ---------------------------------------------------------------------------
alter table payee add column priority int not null default 0;   -- higher wins when several keywords match
alter table payee add column money_in boolean not null default false;  -- keyword also applies to money in

insert into category(code, name, direction, posts_as, gl_code, owner_side) values
 ('salary',            'Salary',                                   'OUT', 'PV', null, false),
 ('statutory',         'EPF / SOCSO / EIS',                        'OUT', 'PV', null, false),
 ('tax',               'Tax (LHDN) and tax agent',                 'OUT', 'PV', null, false),
 ('company_expense',   'Company expense',                          'OUT', 'PV', null, false),
 ('internal_transfer', 'Transfer between Hip Hip accounts',        'BOTH','JV', null, false),
 ('company_income',    'Company income (not tenant rent)',         'IN',  'OR', null, false);

-- Keywords seen on the Public Bank client account (Dec 2026 export). Priority decides when two match,
-- e.g. "HIP HIP MANAGEMENT ... HIRE PURCHASE INSTALMENT" is a loan, not an internal transfer.
insert into payee(name, match_keyword, category_code, priority, notes) values
 ('Rental deposit refund', 'DEPOSIT REFUN',            'deposit_refund',      90, 'Tenant deposit returned; pick the tenancy'),
 ('Rental returned to owner', 'RENTAL REFUND',         'owner_payout',        80, 'Owner payout; unit from the note or the owner name'),
 ('Hire purchase',        'HIRE PU',                   'loan_instalment',     70, 'Company vehicle instalment'),
 ('Salary',               'SALARY',                    'salary',              70, null),
 ('Staff claim',          'STAFF CLAIM',               'staff_claim',         70, null),
 ('EPF (KWSP)',           'KUMPULAN WANG SIMPANAN',    'statutory',           70, null),
 ('SOCSO (PERKESO)',      'PERTUBUHAN KESELAMATAN',    'statutory',           70, null),
 ('LHDN',                 'LEMBAGA HASIL',             'tax',                 70, null),
 ('Tax agent',            'TAX CONSULTANCY',           'tax',                 70, null),
 ('Bank handling charge', 'HANDLING CHRG',             'bank_charge',         70, null),
 ('TNB (Tenaga Nasional)','TENAGA NASIONAL',           'bill_paid_for_owner', 60, 'Unit by TNB account number when the bank shows it'),
 ('Water bill via JMB',   'WATER BILL',                'bill_paid_for_owner', 60, 'Unit from the note'),
 ('Condo management (JMB)','BADAN PENGURUSAN BERSAMA', 'maintenance',         50, 'Unit from the note'),
 ('Own account transfer', 'HIP HIP MANAGEMENT',        'internal_transfer',   10, 'Between Hip Hip accounts');
update payee set priority = 60 where match_keyword in ('HOORAY','INDAH WATER','IWK','SAJ','TNB');

-- Text used to find a unit in a bank note: "B29-12 Paradiso" -> 'B2912' (matches "PARADISO B 29-12", "B2912 R4");
-- landed units use the whole code: "12 Gunung Pulai 3" -> '12GUNUNGPULAI3'.
create or replace function unit_match_key(p_code text) returns text language sql immutable as $$
  select case when p_code ~* '^[A-Z]{1,2}[0-9]{1,2}-[0-9A-Z]{1,3}\M'
              then upper(regexp_replace(split_part(p_code, ' ', 1), '[^A-Za-z0-9]', '', 'g'))
              else upper(regexp_replace(p_code, '[^A-Za-z0-9]', '', 'g')) end
$$;
create or replace function squeeze(p text) returns text language sql immutable as $$
  select upper(regexp_replace(coalesce(p,''), '[^A-Za-z0-9]', '', 'g'))
$$;
-- Whole-word, case-blind "does this text contain this name"
create or replace function has_words(p_text text, p_words text) returns boolean language sql immutable as $$
  select upper(regexp_replace(coalesce(p_text,''), '\s+', ' ', 'g')) ~
         ('(^|[^A-Z0-9])' || regexp_replace(upper(regexp_replace(trim(p_words), '\s+', ' ', 'g')), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g') || '($|[^A-Z0-9])')
$$;

-- Every word of a multi-word name appears in the text, in any order ("Ajeet Saravanan" in "AJEET A/L SARAVANAN")
create or replace function has_all_words(p_text text, p_name text) returns boolean language sql immutable as $$
  select array_length(regexp_split_to_array(trim(p_name), '\s+'), 1) >= 2
     and not exists (select 1 from regexp_split_to_table(trim(p_name), '\s+') w
                      where length(w) >= 2 and not has_words(p_text, w))
$$;

-- The month a bank note talks about ("RENTAL REFUND OCT 2026", "SEPT 2026") or null.
-- With no year, the latest such month on or before the bank date.
create or replace function month_in_text(p_text text, p_on date) returns date language plpgsql immutable as $$
declare m text[]; mo int; y int;
begin
  m := regexp_match(upper(p_text), '(?:^|[^A-Z])(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\s*(20[0-9]{2}|[0-9]{2})?(?:[^0-9]|$)');
  if m is null then return null; end if;
  mo := array_position(array['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'], m[1]);
  if m[2] is not null then y := case when length(m[2]) = 2 then 2000 + m[2]::int else m[2]::int end; end if;
  -- the bank cuts notes short ("NOV 20" for "NOV 2026"), so a year that doesn't fit the bank date is ignored
  if y is null or y not between extract(year from p_on)::int - 1 and extract(year from p_on)::int then
    y := extract(year from p_on)::int; if make_date(y, mo, 1) > p_on then y := y - 1; end if;
  end if;
  return make_date(y, mo, 1);
end $$;

-- Room number in a note ("B1212 R4", "room 5") -> 'Room 4'
create or replace function room_in_text(p_text text) returns text language sql immutable as $$
  select 'Room ' || (regexp_match(upper(p_text), '(?:^|[^A-Z0-9])(?:R|RM|ROOM)\s?([0-9]{1,2})(?:[^0-9]|$)'))[1]
$$;

-- Units mentioned in a bank line (by unit code in the note)
create or replace function units_in_text(p_text text) returns setof unit language sql stable as $$
  select u.* from unit u where length(unit_match_key(u.code)) >= 4 and squeeze(p_text) like '%' || unit_match_key(u.code) || '%'
$$;

-- ---------------------------------------------------------------------------
-- 2. Matching: suggest a category / unit / tenancy for one line.
-- Sure match  -> 'Waiting for tick' (staff still ticks it; nothing posts by itself).
-- Not sure    -> 'Needs attention' with the reason in plain words.
-- ---------------------------------------------------------------------------
create or replace function auto_match_core(p_line bigint) returns text
language plpgsql as $$
declare
  b bank_line; v_desc text; p payee; n int; c category; pa payer_alias; ig ignored_utility_account;
  v_ten text; v_unit int; v_agent int; v_name text; v_how text; v_cat text; v_where text;
begin
  select * into b from bank_line where id = p_line;
  if b.status = 'Posted' then return b.status; end if;
  v_desc := upper(regexp_replace(b.description, '\s+', ' ', 'g'));

  -- 0. A payer staff have already confirmed (from the bank-lines sheet / Needs attention). A note hint wins
  --    when one payer pays for several things (e.g. two units, or rent vs a deposit top-up).
  select x.* into pa from payer_alias x join category k on k.code = x.category_code
   where squeeze(x.payer) = squeeze(b.payer_name) and k.direction in (b.direction, 'BOTH')
     and (x.note_hint is null or squeeze(v_desc) like '%' || squeeze(x.note_hint) || '%')
   order by (x.note_hint is not null) desc, x.id limit 1;
  if pa.id is not null then
    select * into c from category where code = pa.category_code;
    if c.owner_side and pa.unit_id is null then
      update bank_line set status = 'Needs attention', category_code = pa.category_code, tenancy_id = null, unit_id = null,
             attention_reason = 'Staff confirmed this payer is for ' || coalesce(pa.unit_text, '?') || ', but that unit is not set up yet. Add it, then choose it here.',
             match_note = 'Confirmed payer (' || pa.source || ')' where id = p_line;
      return 'Needs attention';
    elsif not c.owner_side then
      update bank_line set status = 'Waiting for tick', attention_reason = null, category_code = pa.category_code,
             match_note = 'Confirmed payer: ' || coalesce(pa.unit_text, c.name) || ' (' || pa.source || ')' where id = p_line;
      return 'Waiting for tick';
    end if;
    v_unit := pa.unit_id; v_ten := pa.tenancy_id;
    if v_ten is null then
      select count(*), min(t.id) into n, v_ten from tenancy t join room m on m.id = t.room_id
       where m.unit_id = v_unit and (pa.room_label is null or m.label = pa.room_label) and tenancy_running(t, b.txn_date);
      if n <> 1 then v_ten := null; end if;
    end if;
    v_where := (select code from unit where id = v_unit) || coalesce(' ' || pa.room_label, '');
    update bank_line set unit_id = v_unit, owner_id = (select owner_id from unit where id = v_unit), tenancy_id = v_ten,
           category_code = pa.category_code, match_note = 'Confirmed payer: ' || v_where || coalesce(' → ' || v_ten, '') || ' (' || pa.source || ')',
           status = case when pa.category_code in ('owner_money_in','agent_remittance') then 'Needs attention'
                         when pa.category_code in ('rent_received','deposit_received','deposit_refund') and v_ten is null then 'Needs attention'
                         else 'Waiting for tick' end,
           attention_reason = case when pa.category_code in ('owner_money_in','agent_remittance') then v_where || ': split it on the receipt screen'
                         when pa.category_code in ('rent_received','deposit_received','deposit_refund') and v_ten is null
                           then v_where || ' is confirmed, but there is no running tenancy for it in the Master Log yet: add the tenancy, then choose it'
                         end
     where id = p_line;
    return (select status from bank_line where id = p_line);
  end if;

  -- payee keyword table (money out, and the few keywords that also apply to money in)
  select * into p from payee
   where v_desc like '%' || upper(match_keyword) || '%' and (b.direction = 'OUT' or money_in)
   order by priority desc, length(match_keyword) desc limit 1;

  if b.direction = 'OUT' then
    if p.id is null then
      update bank_line set status = 'Needs attention', attention_reason = 'Money out to an unknown payee: choose the category' where id = p_line;
      return 'Needs attention';
    end if;
    select * into c from category where code = p.category_code;
    if not c.owner_side then   -- company side: salary, EPF, tax, loan, referral fee, bank charge, own transfer
      update bank_line set status = 'Waiting for tick', attention_reason = null, category_code = p.category_code,
             payee_id = p.id, match_note = p.name || ' (keyword ' || p.match_keyword || ')' where id = p_line;
      return 'Waiting for tick';
    end if;

    -- a utility account that is not a Hip Hip TMS unit (director's own unit, hostel, office, other company)
    if p.category_code = 'bill_paid_for_owner' then
      select * into ig from ignored_utility_account where squeeze(v_desc) like '%' || squeeze(account) || '%' limit 1;
      if ig.account is not null then
        update bank_line set status = 'Needs attention', category_code = null, payee_id = p.id,
               attention_reason = p.name || ' account ' || ig.account || ' (' || ig.label || ') is not a Hip Hip TMS unit: ' || ig.reason
                                  || '. Book it as a company cost or recharge, not to an owner.' where id = p_line;
        return 'Needs attention';
      end if;
    end if;

    -- owner side: find the unit. 1) utility account number, 2) unit code in the note, 3) owner name (payouts)
    v_how := null; v_unit := null;
    select count(*), min(id) into n, v_unit from unit
     where (tnb_account   is not null and squeeze(v_desc) like '%' || squeeze(tnb_account)   || '%')
        or (iwk_account   is not null and squeeze(v_desc) like '%' || squeeze(iwk_account)   || '%')
        or (water_account is not null and squeeze(v_desc) like '%' || squeeze(water_account) || '%');
    if n = 1 then v_how := 'account number'; else v_unit := null; end if;
    if v_unit is null then
      select count(*), min(id) into n, v_unit from units_in_text(v_desc);
      if n = 1 then v_how := 'unit code in the note'; else v_unit := null; end if;
    end if;
    if v_unit is null and p.category_code = 'owner_payout' then
      -- the longest owner name found wins ("TEST OWNER TWO" is not "TEST OWNER"); it must have exactly one unit
      select count(*), min(u.id) into n, v_unit from unit u where u.owner_id = (
        select o.id from owner o where length(o.legal_name) >= 6
           and (has_words(v_desc, o.legal_name) or has_words(v_desc, left(o.legal_name, 25)) or has_all_words(v_desc, o.legal_name))
         order by length(o.legal_name) desc limit 1);
      if n = 1 then v_how := 'owner name'; else v_unit := null; end if;
    end if;
    if v_unit is null then
      update bank_line set status = 'Needs attention', category_code = p.category_code, payee_id = p.id,
             attention_reason = p.name || ': unit not found in the bank text. Choose the unit.' where id = p_line;
      return 'Needs attention';
    end if;
    if p.category_code = 'deposit_refund' then
      select count(*), min(t.id) into n, v_ten from tenancy t join room m on m.id = t.room_id
       where m.unit_id = v_unit and exists (select 1 from deposit_movement d where d.tenancy_id = t.id);
      update bank_line set unit_id = v_unit, owner_id = (select owner_id from unit where id = v_unit), category_code = p.category_code,
             payee_id = p.id, tenancy_id = case when n = 1 then v_ten end,
             status = case when n = 1 then 'Waiting for tick' else 'Needs attention' end,
             attention_reason = case when n = 1 then null else 'Deposit refund for ' || (select code from unit where id = v_unit) || ': choose the tenancy' end,
             match_note = p.name || ', ' || (select code from unit where id = v_unit) || ' by ' || v_how where id = p_line;
      return case when n = 1 then 'Waiting for tick' else 'Needs attention' end;
    end if;
    update bank_line set status = 'Waiting for tick', attention_reason = null, category_code = p.category_code,
           payee_id = p.id, unit_id = v_unit, owner_id = (select owner_id from unit where id = v_unit),
           for_period = case when p.category_code = 'owner_payout'
                             then coalesce(month_in_text(v_desc, b.txn_date), (month_of(b.txn_date) - interval '1 month')::date) end,
           match_note = p.name || ', ' || (select code from unit where id = v_unit) || ' by ' || v_how
             || case when p.category_code = 'owner_payout' then '. Payout for '
                  || to_char(coalesce(month_in_text(v_desc, b.txn_date), (month_of(b.txn_date) - interval '1 month')::date), 'Mon YYYY')
                  || case when month_in_text(v_desc, b.txn_date) is null then ' (assumed: last month)' else ' (from the note)' end else '' end
     where id = p_line;
    return 'Waiting for tick';
  end if;

  -- IN: an IN keyword (e.g. own-account transfer)
  if p.id is not null then
    update bank_line set status = 'Waiting for tick', attention_reason = null, category_code = p.category_code, payee_id = p.id,
           match_note = p.name where id = p_line;
    return 'Waiting for tick';
  end if;

  -- IN: agent remittance (agents send one transfer for a tenant, net of their fee)
  select id into v_agent from agent where bank_text_match is not null and v_desc like '%' || upper(bank_text_match) || '%' limit 1;
  if v_agent is not null then
    update bank_line set status = 'Needs attention', category_code = 'agent_remittance', agent_id = v_agent,
           attention_reason = 'Agent remittance: split it on the receipt screen (gross rent IN, agent fee OUT)' where id = p_line;
    return 'Needs attention';
  end if;

  -- IN: tenant name, among tenancies running on the bank date. Public Bank cuts names at 25 characters,
  -- so the first 25 characters of the tenant's name are enough.
  select count(*), min(t.id), min(tn.full_name) into n, v_ten, v_name
  from tenancy t join tenant tn on tn.id = t.tenant_id
  where length(tn.full_name) >= 4
    and (has_words(v_desc, tn.full_name) or has_all_words(v_desc, tn.full_name)
         or (length(tn.full_name) > 25 and has_words(v_desc, left(tn.full_name, 25)))
         or (length(tn.full_name) > 25 and v_desc like '%' || upper(left(tn.full_name, 25)) || '%'))
    and tenancy_running(t, b.txn_date);
  if n = 1 then
    select m.unit_id into v_unit from tenancy t join room m on m.id = t.room_id where t.id = v_ten;
    v_cat := case when exists (select 1 from tenancy where id = v_ten
                                 and b.amount in (security_deposit, utility_deposit, security_deposit + utility_deposit)
                                 and b.amount <> coalesce(agreed_rent, -1)
                                 and not exists (select 1 from deposit_movement where tenancy_id = v_ten))
                  then 'deposit_received' else 'rent_received' end;
    -- a one-word name ("Sabrina") is too weak to post on: suggest it, but ask a person to confirm
    update bank_line set tenancy_id = v_ten, unit_id = v_unit, owner_id = (select owner_id from unit where id = v_unit),
           category_code = v_cat, payer_name = coalesce(payer_name, v_name),
           status = case when v_name ~ '\s' then 'Waiting for tick' else 'Needs attention' end,
           attention_reason = case when v_name ~ '\s' then null else 'Only a first name matches (' || v_name || '): confirm the tenancy, then Save' end,
           match_note = 'Tenant name: ' || v_name || ' → ' || v_ten where id = p_line;
    return case when v_name ~ '\s' then 'Waiting for tick' else 'Needs attention' end;
  elsif n > 1 then
    -- one payer, several tenancies (a company renting many units): use the unit code in the note to pick
    select count(*), min(t.id) into n, v_ten
    from tenancy t join tenant tn on tn.id = t.tenant_id join room m on m.id = t.room_id
    where (has_words(v_desc, tn.full_name) or has_all_words(v_desc, tn.full_name)
           or (length(tn.full_name) > 25 and v_desc like '%' || upper(left(tn.full_name, 25)) || '%'))
      and m.unit_id in (select id from units_in_text(v_desc))
      and tenancy_running(t, b.txn_date);
    if n = 1 then
      select m.unit_id into v_unit from tenancy t join room m on m.id = t.room_id where t.id = v_ten;
      update bank_line set status = 'Waiting for tick', attention_reason = null, tenancy_id = v_ten, unit_id = v_unit,
             owner_id = (select owner_id from unit where id = v_unit), category_code = 'rent_received',
             match_note = 'Payer rents several units; unit code in the note: ' || (select code from unit where id = v_unit) where id = p_line;
      return 'Waiting for tick';
    end if;
    update bank_line set status = 'Needs attention', attention_reason = 'Name matches more than one tenancy: pick one' where id = p_line;
    return 'Needs attention';
  end if;

  -- IN: unit code in the note ("B17-E7 (Dec)", "Paradiso A32-03", "B1212 R4")
  select count(*), min(id) into n, v_unit from units_in_text(v_desc);
  if n = 1 then
    select count(*), min(t.id) into n, v_ten from tenancy t join room m on m.id = t.room_id
     where m.unit_id = v_unit and tenancy_running(t, b.txn_date)
       and (room_in_text(v_desc) is null or m.label = room_in_text(v_desc)
            or not exists (select 1 from room r2 where r2.unit_id = v_unit and r2.label = room_in_text(v_desc)));
    update bank_line set unit_id = v_unit, owner_id = (select owner_id from unit where id = v_unit), category_code = 'rent_received',
           tenancy_id = case when n = 1 then v_ten end,
           status = case when n = 1 then 'Waiting for tick' else 'Needs attention' end,
           attention_reason = case when n = 1 then null else (select code from unit where id = v_unit) || ' found in the note: choose the room / tenancy' end,
           match_note = 'Unit code in the note: ' || (select code from unit where id = v_unit) where id = p_line;
    return case when n = 1 then 'Waiting for tick' else 'Needs attention' end;
  end if;

  -- IN: no name; exactly one unpaid rent line for this exact amount
  select count(*), min(a.tenancy_id) into n, v_ten
  from v_arrears a where a.owed = b.amount and a.period between month_of(b.txn_date) - interval '2 months' and month_of(b.txn_date);
  if n = 1 then
    select m.unit_id into v_unit from tenancy t join room m on m.id = t.room_id where t.id = v_ten;
    update bank_line set status = 'Waiting for tick', attention_reason = null, tenancy_id = v_ten, unit_id = v_unit,
           owner_id = (select owner_id from unit where id = v_unit), category_code = 'rent_received',
           match_note = 'Only unpaid rent of this exact amount: ' || v_ten || ' (please check the name)' where id = p_line;
    return 'Waiting for tick';
  end if;

  update bank_line set status = 'Needs attention',
         attention_reason = case when n > 1 then 'Several tenants owe this exact amount: pick the tenancy'
                                 else 'Money in with no known tenant name or unit: find the slip' end
   where id = p_line;
  return 'Needs attention';
end $$;

-- Units left out of TMS (directors' own units, Hip Hip's own, Hooray-managed) never post to an owner account
-- by themselves: the line is shown with the reason so Kelly decides how to book it.
create or replace function auto_match(p_line bigint) returns text
language plpgsql as $$
declare v text; u unit;
begin
  v := auto_match_core(p_line);
  select un.* into u from bank_line b join unit un on un.id = b.unit_id where b.id = p_line and b.status <> 'Posted';
  if u.id is not null and not u.managed then
    update bank_line set status = 'Needs attention',
           attention_reason = u.code || ' is not under Hip Hip TMS (' || coalesce(u.excluded_reason, 'excluded') || '). Decide how to book it.'
     where id = p_line;
    return 'Needs attention';
  end if;
  return v;
end $$;

-- Staff choose the category / unit / tenancy by hand (from Needs attention).
create or replace function set_bank_line(p_line bigint, p_category text, p_unit int, p_tenancy text,
                                         p_for_period date default null, p_note text default null)
returns text language plpgsql as $$
declare v_unit int := p_unit; c category;
begin
  if exists (select 1 from bank_line where id = p_line and status = 'Posted') then
    raise exception 'This bank line is already posted. Correct it with an adjustment.';
  end if;
  select * into c from category where code = p_category;
  if c.code is null then raise exception 'Choose a category'; end if;
  if p_tenancy is not null then
    select m.unit_id into v_unit from tenancy t join room m on m.id = t.room_id where t.id = p_tenancy;
  end if;
  if c.owner_side and v_unit is null then raise exception 'Choose the unit for "%"', c.name; end if;
  if p_category = 'other' and coalesce(trim(p_note),'') = '' then raise exception 'Other needs a reason'; end if;
  update bank_line set category_code = p_category, unit_id = v_unit, tenancy_id = p_tenancy,
         owner_id = (select owner_id from unit where id = v_unit),
         for_period = p_for_period, note = coalesce(p_note, note),
         status = 'Waiting for tick', attention_reason = null
   where id = p_line;
  return 'Waiting for tick';
end $$;

-- ---------------------------------------------------------------------------
-- 3. Tick: post one bank line. This is the only place money gets onto an owner's account from the bank.
-- ---------------------------------------------------------------------------
create or replace function tick_bank_line(p_line bigint, p_by text) returns text
language plpgsql as $$
declare
  b bank_line; v_rcpt bigint; v_doc text; v_left numeric; d record; v_per date; s statement; v_kind text; v_prefix text;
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

-- ---------------------------------------------------------------------------
-- 4. Receipt split (agent remittance, mixed payments, overpayments)
-- p_lines: [{fee_code, amount, rent_due_id?, note?}]; p_agent_fee: agent fee taken off the transfer (R7).
-- The lines must add up to the bank amount + agent fee, or it is refused.
-- ---------------------------------------------------------------------------
create or replace function post_split_receipt(p_line bigint, p_tenancy text, p_lines jsonb, p_agent_fee numeric, p_by text)
returns text language plpgsql as $$
declare b bank_line; v_unit int; v_rcpt bigint; v_doc text; v_sum numeric; l jsonb; v_per date; v_rl bigint;
begin
  perform check_role(array['admin','accounts']);
  select * into b from bank_line where id = p_line for update;
  if b.status = 'Posted' then raise exception 'Already posted (%).', b.posted_doc; end if;
  if b.direction <> 'IN' then raise exception 'Only money in can be split into a receipt'; end if;
  select m.unit_id into v_unit from tenancy t join room m on m.id = t.room_id where t.id = p_tenancy;
  if v_unit is null then raise exception 'Choose the tenancy'; end if;
  select coalesce(sum((x->>'amount')::numeric),0) into v_sum from jsonb_array_elements(p_lines) x;
  if v_sum <> b.amount + coalesce(p_agent_fee,0) then
    raise exception 'The split adds up to RM% but the bank line is RM% (+ agent fee RM%). Left to split: RM%',
      v_sum, b.amount, coalesce(p_agent_fee,0), b.amount + coalesce(p_agent_fee,0) - v_sum;
  end if;
  v_per := month_of(b.txn_date);
  v_doc := next_doc_no('OR', b.txn_date);
  insert into receipt(bank_line_id, unit_id, tenancy_id, received_on, total, payer_name, via_agent_id, doc_no, created_by)
  values (b.id, v_unit, p_tenancy, b.txn_date, v_sum,
          coalesce((select tn.full_name from tenancy t join tenant tn on tn.id = t.tenant_id where t.id = p_tenancy), b.description),
          b.agent_id, v_doc, p_by) returning id into v_rcpt;
  for l in select * from jsonb_array_elements(p_lines) loop
    if nullif(l->>'rent_due_id','') is not null and (l->>'amount')::numeric >
       coalesce((select owed from v_arrears a join rent_due d on d.tenancy_id = a.tenancy_id and d.period = a.period
                  where d.id = (l->>'rent_due_id')::bigint), 0) then
      raise exception 'RM% is more than is owed for that month. Put the extra on its own line (advance or credit).', l->>'amount';
    end if;
    if l->>'fee_code' = 'rent' and nullif(l->>'rent_due_id','') is null and coalesce(trim(l->>'note'),'') = '' then
      raise exception 'A rent line not linked to a month needs a note (e.g. "credit held for next month")';
    end if;
    insert into receipt_line(receipt_id, fee_code, amount, period, rent_due_id, note)
    values (v_rcpt, l->>'fee_code', (l->>'amount')::numeric, v_per, nullif(l->>'rent_due_id','')::bigint,
            coalesce(nullif(trim(l->>'note'),''),
                     (select to_char(period,'Mon YY') from rent_due where id = nullif(l->>'rent_due_id','')::bigint)))
    returning id into v_rl;
    if l->>'fee_code' in ('security_deposit','utility_deposit') then
      insert into deposit_movement(tenancy_id, kind, amount, moved_on, receipt_line_id, note)
      values (p_tenancy, case l->>'fee_code' when 'utility_deposit' then 'utility' else 'security' end,
              (l->>'amount')::numeric, b.txn_date, v_rl, v_doc);
    end if;
  end loop;
  if coalesce(p_agent_fee,0) > 0 then                                                         -- R7: gross IN, agent fee OUT
    insert into owner_charge(unit_id, period, kind, description, amount, doc_no, bank_line_id, tenancy_id, created_by)
    values (v_unit, v_per, 'agent_fee', 'Agent fee taken from remittance', p_agent_fee, next_doc_no('ACOM', b.txn_date), b.id, p_tenancy, p_by);
  end if;
  update bank_line set status = 'Posted', category_code = coalesce(category_code, 'rent_received'), tenancy_id = p_tenancy,
         unit_id = v_unit, owner_id = (select owner_id from unit where id = v_unit),
         ticked_by = p_by, ticked_at = now(), posted_doc = v_doc, sql_doc = v_doc, attention_reason = null
   where id = p_line;
  return v_doc;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Month-end
-- ---------------------------------------------------------------------------
-- Go-live month. Before it, history stays in the Master Log and the opening balance carries it,
-- so the rent roll never creates old months (otherwise every tenant would show years of false arrears).
create table app_setting (
  key   text primary key,
  value text not null
);
insert into app_setting values ('go_live', '2027-01-01');

-- Rent-due lines for one tenancy from a given month (first tenancy month prorated by days).
create or replace function generate_rent_due_from(p_tenancy text, p_from date, p_through date) returns int
language plpgsql as $$
declare t tenancy; p date; last date; days int; used int; amt numeric; n int := 0;
begin
  select * into t from tenancy where id = p_tenancy;
  if t.start_date is null or t.agreed_rent is null then return 0; end if;
  p := greatest(month_of(t.start_date), month_of(p_from));
  -- a holdover (still paying after the agreement end date) keeps getting rent due until it moves out
  last := least(coalesce(t.actual_move_out, case when t.holdover_since is null then t.end_date end, p_through), p_through);
  while p <= last loop
    days := extract(day from (p + interval '1 month' - interval '1 day'));
    if p = month_of(t.start_date) and extract(day from t.start_date) > 1 then
      used := days - extract(day from t.start_date)::int + 1;
      amt := round(t.agreed_rent * used / days, 2);
    elsif t.actual_move_out is not null and p = month_of(t.actual_move_out) then
      amt := round(t.agreed_rent * extract(day from t.actual_move_out) / days, 2);
    else
      amt := t.agreed_rent;
    end if;
    insert into rent_due(tenancy_id, period, due_date, amount, note)
    values (t.id, p, p + (t.rent_due_day - 1), amt, case when amt <> t.agreed_rent then 'Part month' end)
    on conflict (tenancy_id, period) do nothing;
    if found then n := n + 1; end if;
    p := (p + interval '1 month')::date;
  end loop;
  return n;
end $$;

-- Rent roll for every tenancy, from go-live up to the month (safe to run again).
create or replace function generate_rent_roll(p_period date) returns int
language sql as $$
  select coalesce(sum(generate_rent_due_from(id, (select value::date from app_setting where key = 'go_live'), p_period)),0)::int
  from tenancy
$$;

-- R1/R2: one TMS charge per unit per month, on the agreed rent, dated the last day of the month. Safe to run again.
create or replace function post_tms_for_month(p_period date, p_by text) returns int
language plpgsql as $$
declare u record; n int := 0; v_end date := (p_period + interval '1 month' - interval '1 day')::date;
begin
  perform check_role(array['admin','accounts']);
  for u in select distinct m.unit_id from rent_due d join tenancy t on t.id = d.tenancy_id join room m on m.id = t.room_id
           join unit un on un.id = m.unit_id
           where d.period = p_period and un.managed loop      -- excluded units (director, Hip Hip-owned, Hooray) pay no Hip Hip TMS
    if exists (select 1 from owner_charge where unit_id = u.unit_id and period = p_period and kind = 'tms') then continue; end if;
    insert into owner_charge(unit_id, period, kind, description, amount, doc_no, created_by)
    select u.unit_id, p_period, 'tms',
           'TMS ' || upper(to_char(p_period,'Mon YY')) || ' (' || trim(trailing '.' from trim(trailing '0' from (rate*100)::text))
             || '% of RM' || to_char(agreed_rent,'FM999,999,990.00')
             || case when cap is not null and raw > cap then ', max RM' || to_char(cap,'FM999,999,990') else '' end || ')',
           fee, next_doc_no('TMS', v_end), p_by
      from tms_amount(u.unit_id, p_period) where fee > 0;
    if found then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- R4: build (or rebuild) the statements for the month from unit_month(). Approved statements are left alone.
create or replace function build_statements(p_period date) returns int
language plpgsql as $$
declare u record; m record; n int := 0;
begin
  if exists (select 1 from month_lock where period >= p_period) then raise exception 'Month % is locked', to_char(p_period,'Mon YYYY'); end if;
  for u in select id from unit where managed loop
    select * into m from unit_month(u.id, p_period);
    if m.opening = 0 and m.total_in = 0 and m.total_out = 0 then continue; end if;
    insert into statement(unit_id, period, opening, total_in, total_out, payout, closing)
    values (u.id, p_period, m.opening, m.total_in, m.total_out, m.payout, m.closing)
    on conflict (unit_id, period) do update
      set opening = excluded.opening, total_in = excluded.total_in, total_out = excluded.total_out,
          payout = excluded.payout, closing = excluded.closing
      where statement.approved_at is null;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function approve_statement(p_unit int, p_period date, p_by text) returns void
language plpgsql as $$
declare s statement; m record;
begin
  perform check_role(array['admin']);                     -- Kelly approves statements
  select * into s from statement where unit_id = p_unit and period = p_period;
  if s.id is null then raise exception 'Build the statement first'; end if;
  select * into m from unit_month(p_unit, p_period);
  if (m.opening, m.total_in, m.total_out, m.payout, m.closing) is distinct from (s.opening, s.total_in, s.total_out, s.payout, s.closing) then
    raise exception 'Figures changed since the statement was built. Rebuild it before approving.';
  end if;
  update statement set approved_by = p_by, approved_at = now() where id = s.id;
end $$;

-- The lines an owner sees. C6: no IC, phone or bank number is read here; tenants appear only as room labels.
-- R5: deposits are not on the statement.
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
         c.doc_no, c.description, null, c.amount
    from owner_charge c where c.unit_id = p_unit and c.period = p_period
  order by 1, 2
$$;

-- What still stops the month from closing. blocking = true must be zero before close_month().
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
  select 'Receipts with fees whose owner is not decided yet', count(*)::int, true, 'Stamping, agreement, booking, cleaning: waiting on Kelly'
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

-- C4: lock the month once every blocking check is zero.
create or replace function close_month(p_period date, p_by text) returns void
language plpgsql as $$
declare bad text;
begin
  perform check_role(array['admin']);
  select string_agg(check_name || ' (' || items || ')', '; ') into bad from month_end_checks(p_period) where blocking and items > 0;
  if bad is not null then raise exception 'Cannot close %: %', to_char(p_period,'Mon YYYY'), bad; end if;
  insert into month_lock(period, locked_by) values (p_period, p_by);
end $$;

-- Payouts happen after the month is closed (the approved statement fixes the amount),
-- so the lock on payouts allows exactly the approved amount, once.
create or replace function forbid_locked_payout() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' and exists (select 1 from statement s where s.unit_id = new.unit_id and s.period = new.period
                                     and s.approved_at is not null and s.payout = new.amount) then
    return new;
  end if;
  if exists (select 1 from month_lock where period >= coalesce(new.period, old.period)) then
    raise exception 'Month % is locked. Only the approved payout can be added.', to_char(coalesce(new.period, old.period),'Mon YYYY');
  end if;
  return coalesce(new, old);
end $$;
drop trigger lock_payout on payout;
create trigger lock_payout before insert or update or delete on payout for each row execute function forbid_locked_payout();

-- Approved statements can't be edited once the month is locked.
create or replace function forbid_locked_statement() returns trigger language plpgsql as $$
begin
  if exists (select 1 from month_lock where period >= coalesce(new.period, old.period)) then
    raise exception 'Month % is locked', to_char(coalesce(new.period, old.period),'Mon YYYY');
  end if;
  return coalesce(new, old);
end $$;
create trigger lock_statement before update or delete on statement for each row execute function forbid_locked_statement();

-- ---------------------------------------------------------------------------
-- Views for the screens
-- ---------------------------------------------------------------------------
create or replace view v_bank_queue as
select b.id, b.txn_date, b.description, b.reference, b.direction, b.amount, b.status, b.attention_reason, b.match_note,
       b.category_code, c.name as category_name, b.unit_id, u.code as unit_code, b.tenancy_id, b.for_period,
       b.posted_doc, b.note, b.ticked_by, b.ticked_at, b.payer_name
  from bank_line b left join category c on c.code = b.category_code left join unit u on u.id = b.unit_id;

create or replace view v_deposits_held as
select t.id as tenancy_id, m.unit_id, u.code as unit_code, m.label as room,
       sum(dm.amount) filter (where dm.kind = 'security') as security_held,
       sum(dm.amount) filter (where dm.kind = 'utility')  as utility_held
  from deposit_movement dm join tenancy t on t.id = dm.tenancy_id join room m on m.id = t.room_id join unit u on u.id = m.unit_id
 group by t.id, m.unit_id, u.code, m.label;

-- ---------------------------------------------------------------------------
-- SQL Account export: Sales > Invoice clipboard import, in the column layout of Kelly's
-- "A28-14 unbilled TMS - SQL import (DRAFT)": one invoice per Hip Hip document (TMS, DNRE, MCW, ACOM).
-- Item code and GL account per kind come from sql_item; unconfirmed ones are exported with a problem note.
-- ---------------------------------------------------------------------------
create table sql_item (
  kind         text primary key,            -- owner_charge.kind
  item_code    text,
  account      text,                         -- GL account for the line
  header_text  text not null,                -- invoice Description, e.g. 'TENANT MANAGEMENT SERVICE FEE'
  doc_day      int not null default 1 check (doc_day between 1 and 28),   -- DocDate = this day of the month
  confirmed    boolean not null default false,
  note         text
);
insert into sql_item(kind, item_code, account, header_text, doc_day, confirmed, note) values
 ('tms',         'TMS01', '500-001', 'TENANT MANAGEMENT SERVICE FEE', 1,  false, 'Item TMS01 as in the A28-14 draft; GL 500-001 to confirm with Kelly'),
 ('utility',     null,    '306-000', 'REIMBURSEMENT - UTILITIES',     10, false, 'DNRE: item to confirm; 306-000 suggested (v6.9 posts TNB/IWK paid on behalf there)'),
 ('maintenance', null,    null,      'REIMBURSEMENT - MAINTENANCE / SINKING FUND', 10, false, 'DNRE: item and GL to confirm'),
 ('repair',      null,    null,      'REPAIR / MAINTENANCE WORK',     10, false, 'MCW: item and GL to confirm'),
 ('cleaning',    null,    null,      'CLEANING',                      10, false, 'CW: item and GL to confirm'),
 ('agent_fee',   null,    null,      'AGENT COMMISSION',              10, false, 'ACOM: item and GL to confirm');

create or replace function sql_invoice_export(p_period date)
returns table(doc_no text, doc_date text, code text, company_name text, terms text, description text,
              currency_code text, currency_rate numeric, seq int, item_code text, item_description text,
              qty numeric, unit_price numeric, amount numeric, tax text, account text, problem text)
language sql stable as $$
  select c.doc_no,
         to_char(make_date(extract(year from c.period)::int, extract(month from c.period)::int, coalesce(i.doc_day, 1)), 'DD/MM/YYYY'),
         u.sql_code,
         upper(coalesce(o.legal_name, o.display_name)) || ' (' || upper(u.code) || ')',
         '30 Days',
         coalesce(i.header_text, upper(c.kind)) || ' - ' || upper(to_char(c.period, 'Mon YYYY')),
         'MYR', 1::numeric, 1, i.item_code, c.description, 1::numeric, c.amount, c.amount, ''::text, i.account,
         nullif(concat_ws('; ',
           case when u.sql_code is null then 'unit has no SQL Account 300- code' end,
           case when i.kind is null then 'no SQL item set for "' || c.kind || '"' end,
           case when i.kind is not null and not i.confirmed then 'item/GL not confirmed (' || coalesce(i.note, '') || ')' end,
           case when not u.managed then 'unit is not under Hip Hip TMS' end), '')
    from owner_charge c join unit u on u.id = c.unit_id left join owner o on o.id = u.owner_id
    left join sql_item i on i.kind = c.kind
   where c.period = date_trunc('month', p_period)::date and c.kind <> 'adjustment' and c.amount > 0
   order by c.kind, c.doc_no
$$;


-- ---------------------------------------------------------------------------
-- SQL Account payment import, following Kelly's "May-Oct 2026 SQL Import (2025 method) v6.9":
--   Customer Payment (OR): rent / deposit / booking from a tenant, on the OWNER's 300- code (tenants never get a code)
--   Customer Refund (PV):  rental refund (payout) or deposit refund, on the same owner code
--   Supplier Payment:      JMB / management office and repair suppliers (400- codes)
--   Cash Book PV / OR:     everything else, straight to a GL account (TNB/IWK 306-000, salary 410-001 ...)
-- Payment method 310-000 = Public Bank 3206984010. Document numbers follow SQL: OR/26/12/001, PV/26/12/001.
-- ---------------------------------------------------------------------------
alter table bank_line add column sql_doc text unique;
update doc_series set format = 'OR/{YY}/{MM}/{NNN}', note = 'Official receipt (SQL Account style, as in the v6.9 import)' where doc_type = 'OR';
update doc_series set format = 'PV/{YY}/{MM}/{NNN}', note = 'Payment voucher: payouts, bills, company costs (SQL Account style)' where doc_type = 'PV';
alter table project add column jmb_supplier_code text;   -- the JMB / management office as a SQL supplier (400-)

create table sql_gl_map (
  category_code text primary key references category(code),
  sheet         text not null check (sheet in ('customer_payment','customer_refund','supplier','cash_book_pv','cash_book_or')),
  gl            text,             -- cash book only; null = found another way (loan table) or not known yet
  gl_name       text,
  confirmed     boolean not null default true,
  note          text
);
insert into sql_gl_map values
 ('rent_received',       'customer_payment', null,      null, true,  'Owner 300- code'),
 ('deposit_received',    'customer_payment', null,      null, true,  'Owner 300- code'),
 ('owner_money_in',      'customer_payment', null,      null, true,  'Owner 300- code'),
 ('agent_remittance',    'customer_payment', null,      null, true,  'Owner 300- code'),
 ('owner_payout',        'customer_refund',  null,      null, true,  'Owner 300- code'),
 ('deposit_refund',      'customer_refund',  null,      null, true,  'Owner 300- code'),
 ('maintenance',         'supplier',         null,      null, true,  'JMB supplier code'),
 ('repair_paid',         'supplier',         null,      null, true,  'Repair supplier code'),
 ('bill_paid_for_owner', 'cash_book_pv',     '306-000', 'Utilities paid on behalf of owners/units', true, 'v6.9'),
 ('salary',              'cash_book_pv',     '410-001', 'Salary', true, 'v6.9'),
 ('statutory',           'cash_book_pv',     '909-000', 'SOCSO/EIS contribution', false, 'v6.9 has 909-000 for SOCSO/EIS only; EPF (KWSP) GL to confirm'),
 ('tax',                 'cash_book_pv',     '415-000', 'Provision of taxation', true, 'v6.9'),
 ('staff_claim',         'cash_book_pv',     '937-000', 'Staff claims / reimbursements', true, 'v6.9'),
 ('bank_charge',         'cash_book_pv',     '902-000', 'Bank charges', true, 'v6.9'),
 ('referral_fee',        'cash_book_pv',     '930-000', 'Referral fee paid (Hooray Management)', true, 'v6.9'),
 ('loan_instalment',     'cash_book_pv',     null,      null, true,  'Loan GL from sql_loan (account or plate in the bank text)'),
 ('internal_transfer',   'cash_book_pv',     null,      null, false, 'Transfers between Hip Hip accounts: GL to confirm'),
 ('company_expense',     'cash_book_pv',     null,      null, false, 'GL to choose per line'),
 ('company_income',      'cash_book_or',     null,      null, false, 'e.g. PERKESO wage subsidy: GL to confirm');

create table sql_supplier (keyword text primary key, code text not null, name text not null);
insert into sql_supplier values
 ('MERAK KAYANGAN','400-B0006','Badan Pengurusan Bersama Merak Kayangan (Paradiso)'),
 ('BERSAMA ALMAS','400-B0003','Badan Pengurusan Bersama Almas'),
 ('MERIDIAN MEDINI','400-B0002','Badan Pengurusan Bersama Pangsapuri Meridian Medini'),
 ('ONE MEDINI','400-B0005','Badan Pengurusan Bersama One Medini'),
 ('AMARA LARKIN','400-B0004','Badan Pengurusan Bersama Amara Larkin'),
 ('UJANA EXECUTIVE','400-P0003','Perbadanan Pengurusan Ujana Executive'),
 ('SURIAMAS','400-P0001','Perbadanan Pengurusan Suriamas'),
 ('HARMONIA','400-P0002','Persatuan Penduduk Harmonia Taman Sri Penawar'),
 ('LARKIN RESIDENSI','400-P0004','Perbadanan Pengurusan Pangsapuri Larkin Residensi'),
 ('TANRADIO','400-T0003','Tanradio.com Electrical Sdn Bhd'),
 ('WANG WANG AIRCOND','400-W0001','Wang Wang Aircond Enterprise'),
 ('COOL AIR','400-C0002','Cool Air Condition Engineering'),
 ('YES ELECTRIC','400-Y0001','Yes Electric Sales & Services'),
 ('AHSIONG','400-A0001','Ahsiong Renovation Enterprise'),
 ('HUP HENG','400-H0002','Hup Heng Lighting & Electrical Sdn Bhd'),
 ('SOON HUAT','400-S0004','Soon Huat Mawai Sdn Bhd'),
 ('NK CAR CARE','400-N0001','NK Car Care Sdn Bhd'),
 ('JNC MANAGEMENT','400-J0001','JNC Management Services');
-- Public Bank cuts the JMB name at 25 characters ("BADAN PENGURUSAN BERSAMA"), so the unit's project decides
update project set jmb_supplier_code = '400-B0006' where name ilike 'Paradiso%';
update project set jmb_supplier_code = '400-B0003' where name ilike 'Almas%';
update project set jmb_supplier_code = '400-B0002' where name ilike 'Meridin%';
update project set jmb_supplier_code = '400-B0005' where name ilike 'One Medini%';
update project set jmb_supplier_code = '400-B0004' where name ilike 'Season Larkin%';
update project set jmb_supplier_code = '400-P0003' where name ilike 'Ujana%';
update project set jmb_supplier_code = '400-P0001' where name ilike 'Suria Mas%';
update project set jmb_supplier_code = '400-P0004' where name ilike 'Larkin Residence%';

create table sql_loan (keyword text primary key, gl text not null, gl_name text not null);
insert into sql_loan values
 ('02681073722','470-002','HLB loan A/C 02681073722'),
 ('02681071511','470-001','Term loan HLB 02681071511'),
 ('02600190758','470-003','Term loan HLB 02600190758'),
 ('VNJ1345','460-030','H.P. creditor - Lexus VNJ 1345'),
 ('LEXUS','460-030','H.P. creditor - Lexus VNJ 1345'),
 ('JXH5756','460-020','H.P. creditor - Axia JXH 5756'),
 ('JVH5756','460-020','H.P. creditor - Axia JXH 5756'),
 ('AXIA','460-020','H.P. creditor - Axia JXH 5756');

create or replace function sql_payment_export(p_from date, p_to date)
returns table(sheet text, doc_no text, doc_date text, code text, company_name text, description text,
              amount numeric, gl text, gl_name text, bank_line_id bigint, problem text)
language sql stable as $$
  with l as (
    select b.*, m.sheet as sh, m.gl as map_gl, m.gl_name as map_gl_name, m.confirmed as map_ok, m.note as map_note,
           u.code as unit_code, u.sql_code, u.managed,
           coalesce(nullif(b.payer_name, ''), split_part(b.description, ' · ', 2)) as party,
           coalesce(nullif(regexp_replace(b.description, '^[^·]*·\s*', ''), ''), b.description) as bank_text,
           ' [bank ref ' || split_part(coalesce(b.reference, ''), ' ', 1) || ']' as ref
      from bank_line b left join sql_gl_map m on m.category_code = b.category_code
      left join unit u on u.id = b.unit_id
     where b.status = 'Posted' and b.txn_date between p_from and p_to
  ), x as (
    select l.*,
      case l.sh
        when 'supplier' then coalesce(
          (select s.code from sql_supplier s where squeeze(l.description) like '%' || squeeze(s.keyword) || '%' order by length(s.keyword) desc limit 1),
          case when l.category_code = 'maintenance' then (select p.jmb_supplier_code from unit u2 join project p on p.id = u2.project_id where u2.id = l.unit_id) end)
        when 'customer_payment' then l.sql_code when 'customer_refund' then l.sql_code end as cust_code,
      case when l.category_code = 'loan_instalment'
           then (select lo.gl from sql_loan lo where squeeze(l.description) like '%' || squeeze(lo.keyword) || '%' order by length(lo.keyword) desc limit 1)
           else l.map_gl end as cb_gl,
      case when l.category_code = 'loan_instalment'
           then (select lo.gl_name from sql_loan lo where squeeze(l.description) like '%' || squeeze(lo.keyword) || '%' order by length(lo.keyword) desc limit 1)
           else coalesce(l.map_gl_name, (select name from category where code = l.category_code)) end as cb_gl_name,
      (select r.payer_name from receipt r where r.bank_line_id = l.id order by r.id limit 1) as rcpt_payer,
      (select tn.full_name from tenancy t join tenant tn on tn.id = t.tenant_id where t.id = l.tenancy_id) as tenant_name
    from l
  )
  select coalesce(x.sh, 'unknown'), x.sql_doc, to_char(x.txn_date, 'DD/MM/YYYY'),
         case when x.sh in ('cash_book_pv','cash_book_or') then null else x.cust_code end,
         left(x.party, 100),
         left(case x.sh
           when 'customer_payment' then 'Payment Received From Tenant (' || coalesce(x.tenant_name, x.rcpt_payer, x.party) || ') - '
                || case x.category_code when 'deposit_received' then 'Deposit' when 'rent_received' then 'Rental'
                                        when 'agent_remittance' then 'Rental via agent' else 'Payment' end
                || coalesce(' ' || x.unit_code, '') || x.ref
           when 'customer_refund' then case x.category_code
                when 'owner_payout' then 'Rental Refund - ' || to_char(coalesce(x.for_period, x.txn_date), 'Mon YY') || x.ref
                else 'Bal. Depo Refund to Previous Tenant (' || coalesce(x.tenant_name, x.party) || ')' || coalesce(' - ' || x.unit_code, '') || x.ref end
           when 'supplier' then 'Payment to ' || x.bank_text || coalesce(' - ' || x.unit_code, '') || x.ref
           else x.bank_text || x.ref end, 200),
         x.amount,
         case when x.sh in ('cash_book_pv','cash_book_or') then x.cb_gl end,
         case when x.sh in ('cash_book_pv','cash_book_or') then x.cb_gl_name end,
         x.id,
         nullif(concat_ws('; ',
           case when x.sh is null then 'no SQL sheet for category "' || coalesce(x.category_code, '-') || '"' end,
           case when x.sql_doc is null then 'no document number (posted before numbering was added)' end,
           case when x.sh in ('customer_payment','customer_refund') and x.cust_code is null
                then coalesce(x.unit_code, 'unit') || ' has no SQL Account 300- code' end,
           case when x.sh = 'supplier' and x.cust_code is null then 'supplier code not known (add it to sql_supplier)' end,
           case when x.sh in ('cash_book_pv','cash_book_or') and x.cb_gl is null then 'GL account not known' end,
           case when x.sh in ('cash_book_pv','cash_book_or') and x.cb_gl is not null and not x.map_ok then 'GL to confirm (' || x.map_note || ')' end,
           case when x.unit_id is not null and not x.managed then x.unit_code || ' is not under Hip Hip TMS' end), '')
    from x
   order by x.txn_date, x.sql_doc
$$;
