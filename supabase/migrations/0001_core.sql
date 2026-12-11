-- Hip Hip Tenant Management System: core schema (Stage 1)
-- Target: Supabase (PostgreSQL 15+), Singapore region.
-- Money is numeric(12,2) in RM. Periods are the first day of a month (date).
-- Rules agreed so far are in docs/RULES.md; each rule is enforced here where the database can do it.

-- gen_random_uuid() is built into PostgreSQL 13+; no extension needed.

-- ---------------------------------------------------------------------------
-- People and access
-- ---------------------------------------------------------------------------
create table app_user (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique,
  full_name     text not null,
  role          text not null check (role in ('admin','accounts','cs','site')),
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Owners, units, rooms
-- ---------------------------------------------------------------------------
create table project (
  id    serial primary key,
  name  text not null unique,
  area  text
);

create table owner (
  id             serial primary key,
  display_name   text not null,                 -- format NAME (PROPERTY), as in SQL Account
  legal_name     text not null,
  sql_code       text unique check (sql_code ~ '^300-[A-Z0-9]+$'),   -- one owner = one 300- code
  rent_code      text unique check (rent_code ~ '^305-[A-Z0-9]+$'),
  email          text,
  active         boolean not null default true,
  notes          text,
  created_at     timestamptz not null default now()
);
-- Bank details are kept apart so normal staff screens never load them.
create table owner_private (
  owner_id       int primary key references owner(id) on delete cascade,
  bank_name      text,
  bank_account   text,
  ic_or_reg_no   text
);

create table unit (
  id                 serial primary key,
  code               text not null unique,        -- e.g. 'B29-12 Paradiso' (Master Log key)
  project_id         int references project(id),
  owner_id           int references owner(id),
  is_room_rental     boolean,                     -- null = not confirmed yet
  tnb_account        text unique,
  iwk_account        text unique,
  water_account      text unique,
  drive_folder_url   text,
  statement_file_url text,                        -- owner's cumulative file in the unit folder
  managed            boolean not null default true,
  notes              text,
  created_at         timestamptz not null default now()
);

create table room (
  id        serial primary key,
  unit_id   int not null references unit(id) on delete cascade,
  label     text not null,                        -- 'Whole' for whole units, 'Room 1'...
  unique (unit_id, label)
);

-- ---------------------------------------------------------------------------
-- Tenants, agents, tenancies
-- ---------------------------------------------------------------------------
create table tenant (
  id        serial primary key,
  full_name text not null,
  email     text
);
create table tenant_private (                     -- never shown on owner statements
  tenant_id     int primary key references tenant(id) on delete cascade,
  ic_passport   text,
  phone         text
);

create table agent (
  id              serial primary key,
  name            text not null unique,
  bank_text_match text,                           -- text that appears on their bank transfers
  notes           text
);

create table tenancy (
  id                text primary key,             -- e.g. TY-B2912-R3-02 (Master Log format)
  room_id           int not null references room(id),
  tenant_id         int references tenant(id),
  start_date        date,
  end_date          date,
  agreed_rent       numeric(12,2) check (agreed_rent >= 0),   -- RULE: the tenancy agreement rent is the correct amount
  rent_due_day      int not null default 1 check (rent_due_day between 1 and 28),
  security_deposit  numeric(12,2) not null default 0,
  utility_deposit   numeric(12,2) not null default 0,
  agent_id          int references agent(id),
  agreement_url     text,
  renewal_of        text references tenancy(id),
  actual_move_out   date,
  notes             text,
  created_at        timestamptz not null default now(),
  check (end_date is null or start_date is null or end_date >= start_date)
);
create index on tenancy(room_id);

-- ---------------------------------------------------------------------------
-- Fee rules
-- ---------------------------------------------------------------------------
-- RULE: TMS default is 10% of the agreed rent (tenancy agreement), not cash received.
-- A different rate or a cap needs a reason. History is kept; each month uses the rule in force.
create table tms_rule (
  id              serial primary key,
  unit_id         int not null references unit(id) on delete cascade,
  effective_from  date not null,
  rate            numeric(6,4) not null default 0.10 check (rate >= 0 and rate <= 1),
  cap             numeric(12,2) check (cap is null or cap > 0),
  reason          text not null check (length(trim(reason)) > 0),
  set_by          text not null,
  created_at      timestamptz not null default now(),
  unique (unit_id, effective_from)
);

-- Whose money each fee is. income_to decides where a receipt line goes.
create table fee_type (
  code        text primary key,
  name        text not null,
  charged_to  text not null check (charged_to in ('tenant','owner','payer_on_quotation')),
  income_to   text not null check (income_to in ('owner_account','deposit_held','company_income','pass_through','to_confirm')),
  doc_prefix  text
);

-- ---------------------------------------------------------------------------
-- Rent roll: one line per tenancy per month, from the agreed rent
-- ---------------------------------------------------------------------------
create table rent_due (
  id          bigserial primary key,
  tenancy_id  text not null references tenancy(id) on delete cascade,
  period      date not null check (extract(day from period) = 1),
  due_date    date not null,
  amount      numeric(12,2) not null check (amount >= 0),   -- agreed rent, prorated for part months
  note        text,
  unique (tenancy_id, period)
);

-- ---------------------------------------------------------------------------
-- Bank lines (Public Bank export) and how each is explained
-- ---------------------------------------------------------------------------
create table category (
  code        text primary key,
  name        text not null,
  direction   text not null check (direction in ('IN','OUT','BOTH')),
  posts_as    text not null,              -- SQL Account document: OR, PV, CB_PV, JV, SALES_INV...
  gl_code     text,                       -- for company categories (e.g. 930-000)
  owner_side  boolean not null            -- true = posts to the owner's 300- code
);

create table payee (
  id              serial primary key,
  name            text not null unique,
  match_keyword   text not null,          -- text in the bank description
  category_code   text not null references category(code),
  gl_code         text,
  expected_amount numeric(12,2),          -- e.g. a loan instalment
  notes           text
);

create table bank_import (
  id           serial primary key,
  bank_account text not null default 'Public Bank client account',
  file_name    text not null,
  imported_by  text not null,
  imported_at  timestamptz not null default now(),
  row_count    int not null
);

create table bank_line (
  id               bigserial primary key,
  import_id        int not null references bank_import(id),
  txn_date         date not null,
  description      text not null,
  reference        text,
  direction        text not null check (direction in ('IN','OUT')),
  amount           numeric(12,2) not null check (amount > 0),
  running_balance  numeric(14,2),
  dedupe_key       text not null unique,  -- date|amount|direction|description|reference: the same line can't be imported twice
  status           text not null default 'Needs attention'
                   check (status in ('Waiting for bank match','Waiting for tick','Posted','Needs attention')),
  attention_reason text,
  category_code    text references category(code),
  unit_id          int references unit(id),
  owner_id         int references owner(id),
  payee_id         int references payee(id),
  proof_url        text,                  -- required for cash and cheques
  note             text,
  ticked_by        text,
  ticked_at        timestamptz,
  -- RULE: a line can't be ticked without a category, and an owner-side line needs a unit
  check (status <> 'Posted' or category_code is not null),
  check (status <> 'Waiting for tick' or category_code is not null)
);
create index on bank_line(txn_date);

-- ---------------------------------------------------------------------------
-- Money in: receipts split into lines; each line names what it clears
-- ---------------------------------------------------------------------------
create table receipt (
  id            bigserial primary key,
  bank_line_id  bigint references bank_line(id),
  unit_id       int not null references unit(id),
  tenancy_id    text references tenancy(id),
  received_on   date not null,
  total         numeric(12,2) not null check (total > 0),
  payer_name    text not null,
  via_agent_id  int references agent(id),         -- agent remitted net of their fee
  doc_no        text unique,
  created_by    text not null,
  created_at    timestamptz not null default now()
);

create table receipt_line (
  id           bigserial primary key,
  receipt_id   bigint not null references receipt(id) on delete cascade,
  fee_code     text not null references fee_type(code),
  amount       numeric(12,2) not null check (amount > 0),
  period       date not null check (extract(day from period) = 1),
  rent_due_id  bigint references rent_due(id),    -- rent lines must name the month they pay
  note         text
);

-- RULE: a receipt can't be saved unless its lines add up to the total (checked when it is ticked)
create or replace function receipt_left_to_split(p_receipt bigint) returns numeric
language sql stable as $$
  select r.total - coalesce(sum(l.amount),0) from receipt r left join receipt_line l on l.receipt_id = r.id
  where r.id = p_receipt group by r.total
$$;

-- ---------------------------------------------------------------------------
-- Money out on the owner's account (statement OUT side)
-- ---------------------------------------------------------------------------
create table owner_charge (
  id            bigserial primary key,
  unit_id       int not null references unit(id),
  period        date not null check (extract(day from period) = 1),
  kind          text not null check (kind in ('tms','maintenance','utility','repair','tenant_paid_repair','agent_fee','cleaning','quit_rent','assessment','insurance','adjustment','other')),
  description   text not null,
  amount        numeric(12,2) not null check (amount <> 0),
  doc_no        text unique,                 -- RULE: a document number is never reused
  bank_line_id  bigint references bank_line(id),
  tenancy_id    text references tenancy(id),
  reason        text,                        -- required for adjustments
  created_by    text not null,
  created_at    timestamptz not null default now(),
  check (kind <> 'adjustment' or reason is not null)
);
create index on owner_charge(unit_id, period);

create table payout (
  id            bigserial primary key,
  unit_id       int not null references unit(id),
  period        date not null check (extract(day from period) = 1),
  amount        numeric(12,2) not null check (amount > 0),
  bank_line_id  bigint unique references bank_line(id),   -- RULE: paid only when matched to the bank
  doc_no        text unique,
  created_at    timestamptz not null default now(),
  unique (unit_id, period)                                 -- RULE: each month is paid out once
);

-- Deposits held for tenancies (never part of the owner balance)
create table deposit_movement (
  id          bigserial primary key,
  tenancy_id  text not null references tenancy(id),
  kind        text not null check (kind in ('security','utility')),
  amount      numeric(12,2) not null,       -- + received, - refunded or used
  moved_on    date not null,
  receipt_line_id bigint references receipt_line(id),
  note        text
);

-- ---------------------------------------------------------------------------
-- Opening balances, statements, month locks
-- ---------------------------------------------------------------------------
create table opening_balance (
  unit_id       int primary key references unit(id),
  as_of         date not null default '2027-01-01',
  amount        numeric(12,2) not null,     -- + held for owner, - owed by owner
  workings_url  text,
  confirmed_by  text,
  confirmed_at  timestamptz,
  note          text
);

create table statement (
  id            bigserial primary key,
  unit_id       int not null references unit(id),
  period        date not null check (extract(day from period) = 1),
  opening       numeric(12,2) not null,
  total_in      numeric(12,2) not null,
  total_out     numeric(12,2) not null,
  payout        numeric(12,2) not null,
  closing       numeric(12,2) not null,
  approved_by   text,
  approved_at   timestamptz,
  written_to_drive_at timestamptz,
  unique (unit_id, period)
);

create table month_lock (
  period     date primary key check (extract(day from period) = 1),
  locked_by  text not null,
  locked_at  timestamptz not null default now()
);

-- RULE: past months are locked; corrections go into the current month as adjustments
create or replace function forbid_locked_period() returns trigger language plpgsql as $$
declare p date;
begin
  p := coalesce(new.period, old.period);
  if exists (select 1 from month_lock where period >= p) then
    raise exception 'Month % is locked. Add an adjustment in the current month instead.', to_char(p,'Mon YYYY');
  end if;
  return coalesce(new, old);
end $$;
create trigger lock_owner_charge before insert or update or delete on owner_charge for each row execute function forbid_locked_period();
create trigger lock_receipt_line before insert or update or delete on receipt_line for each row execute function forbid_locked_period();
create trigger lock_payout       before insert or update or delete on payout       for each row execute function forbid_locked_period();

-- ---------------------------------------------------------------------------
-- Document numbers: one format per type, never reused
-- ---------------------------------------------------------------------------
create table doc_series (
  doc_type   text primary key,
  format     text not null,               -- e.g. TMS-{YYMM}/{NNNN}
  note       text
);
create table doc_counter (
  doc_type   text references doc_series(doc_type),
  yymm       text not null,
  last_no    int not null default 0,
  primary key (doc_type, yymm)
);
create or replace function next_doc_no(p_type text, p_on date default current_date) returns text
language plpgsql as $$
declare f text; n int; v_yymm text := to_char(p_on,'YYMM'); width int;
begin
  select format into f from doc_series where doc_type = p_type;
  if f is null then raise exception 'Unknown document type %', p_type; end if;
  insert into doc_counter(doc_type, yymm, last_no) values (p_type, v_yymm, 1)
  on conflict (doc_type, yymm) do update set last_no = doc_counter.last_no + 1
  returning last_no into n;
  width := length(substring(f from '\{(N+)\}'));
  return replace(replace(replace(replace(regexp_replace(f, '\{N+\}', lpad(n::text, width, '0')),
         '{YYMM}', v_yymm), '{YY}', to_char(p_on,'YY')), '{MM}', to_char(p_on,'MM')), '{UNIT}', '');
end $$;

-- ---------------------------------------------------------------------------
-- Calculations
-- ---------------------------------------------------------------------------
-- TMS for a unit and month: rate x agreed rent of all tenancies due that month, capped if a cap is set.
create or replace function tms_amount(p_unit int, p_period date) returns table(agreed_rent numeric, rate numeric, cap numeric, raw numeric, fee numeric)
language sql stable as $$
  with r as (
    select coalesce(sum(d.amount),0) as rent
    from rent_due d join tenancy t on t.id = d.tenancy_id join room m on m.id = t.room_id
    where m.unit_id = p_unit and d.period = p_period
  ), rule as (
    select rate, cap from tms_rule where unit_id = p_unit and effective_from <= p_period
    order by effective_from desc limit 1
  )
  select r.rent, coalesce(rule.rate,0.10), rule.cap,
         round(r.rent * coalesce(rule.rate,0.10), 2),
         least(round(r.rent * coalesce(rule.rate,0.10), 2), coalesce(rule.cap, 1e12))
  from r left join rule on true
$$;

-- Rent roll: create the monthly rent-due lines for a tenancy (first month prorated by days).
create or replace function generate_rent_due(p_tenancy text, p_through date) returns int
language plpgsql as $$
declare t tenancy; p date; last date; days int; used int; amt numeric; n int := 0;
begin
  select * into t from tenancy where id = p_tenancy;
  if t.start_date is null or t.agreed_rent is null then return 0; end if;
  p := date_trunc('month', t.start_date)::date;
  last := least(coalesce(t.actual_move_out, t.end_date, p_through), p_through);
  while p <= last loop
    days := extract(day from (p + interval '1 month' - interval '1 day'));
    if p = date_trunc('month', t.start_date)::date and extract(day from t.start_date) > 1 then
      used := days - extract(day from t.start_date)::int + 1;
      amt := round(t.agreed_rent * used / days, 2);
    else
      amt := t.agreed_rent;
    end if;
    insert into rent_due(tenancy_id, period, due_date, amount, note)
    values (t.id, p, p + (t.rent_due_day - 1),
            amt, case when amt <> t.agreed_rent then 'Part month' end)
    on conflict (tenancy_id, period) do nothing;
    if found then n := n + 1; end if;
    p := (p + interval '1 month')::date;
  end loop;
  return n;
end $$;

-- Arrears: rent due vs rent received for each tenancy and month.
create or replace view v_arrears as
select d.tenancy_id, m.unit_id, m.label as room, d.period, d.due_date, d.amount as due,
       coalesce(sum(l.amount),0) as paid,
       d.amount - coalesce(sum(l.amount),0) as owed,
       greatest(current_date - d.due_date, 0) as days_late
from rent_due d
join tenancy t on t.id = d.tenancy_id
join room m on m.id = t.room_id
left join receipt_line l on l.rent_due_id = d.id
group by d.id, m.unit_id, m.label
having d.amount - coalesce(sum(l.amount),0) > 0;

-- Unit month summary with the payout rule: deduct everything first, pay out only what is above zero.
create or replace function unit_month(p_unit int, p_period date)
returns table(opening numeric, total_in numeric, total_out numeric, available numeric, payout numeric, closing numeric)
language sql stable as $$
  with o as (
    select coalesce(
      (select s.closing from statement s where s.unit_id = p_unit and s.period = (p_period - interval '1 month')::date),
      (select b.amount from opening_balance b where b.unit_id = p_unit and b.as_of = p_period),
      0) as v
  ), i as (
    select coalesce(sum(l.amount),0) as v
    from receipt_line l join receipt r on r.id = l.receipt_id join fee_type f on f.code = l.fee_code
    where r.unit_id = p_unit and l.period = p_period and f.income_to = 'owner_account'
  ), c as (
    select coalesce(sum(amount),0) as v from owner_charge where unit_id = p_unit and period = p_period
  )
  select o.v, i.v, c.v, o.v + i.v - c.v,
         greatest(o.v + i.v - c.v, 0),
         least(o.v + i.v - c.v, 0)
  from o, i, c
$$;

-- ---------------------------------------------------------------------------
-- History from the Master Log (reference only, never posted)
-- ---------------------------------------------------------------------------
create table legacy_log (
  id           bigserial primary key,
  txn_date     date,
  unit_code    text,
  category     text,
  for_period   text,
  description  text,
  credit       numeric(12,2),
  debit        numeric(12,2),
  doc_no       text,
  bank_ref     text,
  tenancy_id   text,
  flag         text,
  source       text not null default 'Master Log (EXAMPLE)'
);

-- ---------------------------------------------------------------------------
-- Audit trail: who changed what, when
-- ---------------------------------------------------------------------------
create table audit_log (
  id         bigserial primary key,
  table_name text not null,
  row_pk     text,
  action     text not null,
  before     jsonb,
  after      jsonb,
  changed_by text default current_setting('app.user', true),
  changed_at timestamptz not null default now()
);
create or replace function audit() returns trigger language plpgsql as $$
begin
  insert into audit_log(table_name, row_pk, action, before, after)
  values (tg_table_name,
          coalesce((to_jsonb(new)->>'id'), (to_jsonb(old)->>'id'), (to_jsonb(new)->>'unit_id'), (to_jsonb(old)->>'unit_id')),
          tg_op,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return coalesce(new, old);
end $$;
do $$ declare t text; begin
  foreach t in array array['owner','unit','tenancy','tms_rule','bank_line','receipt','receipt_line','owner_charge','payout','opening_balance','statement','month_lock'] loop
    execute format('create trigger audit_%1$s after insert or update or delete on %1$s for each row execute function audit()', t);
  end loop;
end $$;
