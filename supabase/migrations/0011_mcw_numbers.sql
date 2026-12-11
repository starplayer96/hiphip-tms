-- MCW invoice numbers by area (user, 12 Dec 2026): MCW-YYMM-XX##
--   XX = DE (Desaru), JB (Johor Bahru) or KL (Kuala Lumpur); ## restarts at 01 each month for each area.
--   e.g. MCW-2601-DE01, MCW-2601-JB01, MCW-2505-KL01

alter table project add column if not exists mcw_area text check (mcw_area in ('DE','JB','KL'));

update project set mcw_area = case
  when name ilike 'Almas%' or name ilike 'Paradiso%' then 'JB'          -- user: Almas and Paradiso are JB
  when name ilike 'Estana Court%' then 'KL'                               -- user: Estana Court is KL
  when area = 'Desaru' then 'DE'
  when area in ('JB','Iskandar') then 'JB'
  when area in ('KL','Ampang','PJ') then 'KL'
end where mcw_area is null;
update project set area = 'JB' where name ilike 'Almas%' and area = 'KL';

update doc_series set format = 'MCW-{YYMM}-{AREA}{NN}',
       note = 'Maintenance / repair invoice to owner. Area DE, JB or KL from the project; number restarts each month per area'
 where doc_type = 'MCW';

create or replace function next_mcw_no(p_unit int, p_on date) returns text language plpgsql as $$
declare v_area text; v_proj text; n int; v_key text;
begin
  select p.mcw_area, p.name into v_area, v_proj from unit u left join project p on p.id = u.project_id where u.id = p_unit;
  if v_area is null then
    raise exception 'Set the MCW area (DE, JB or KL) for project "%" on the Units page first', coalesce(v_proj, '(no project)');
  end if;
  v_key := to_char(p_on, 'YYMM') || '-' || v_area;
  insert into doc_counter(doc_type, yymm, last_no) values ('MCW', v_key, 1)
  on conflict (doc_type, yymm) do update set last_no = doc_counter.last_no + 1
  returning last_no into n;
  return 'MCW-' || v_key || lpad(n::text, 2, '0');
end $$;
revoke execute on function next_mcw_no(int, date) from public, anon;
grant execute on function next_mcw_no(int, date) to authenticated, service_role;

-- invoice_repair: use the area number
do $$ declare d text; begin
  d := pg_get_functiondef('invoice_repair(bigint,text)'::regprocedure);
  if position('next_doc_no(''MCW'', v_today)' in d) = 0 then raise exception 'invoice_repair body not as expected'; end if;
  execute replace(d, 'next_doc_no(''MCW'', v_today)', 'next_mcw_no(j.unit_id, v_today)');
end $$;

-- tick_bank_line: a repair paid with no job also gets the area number
do $$ declare d text; begin
  d := pg_get_functiondef('tick_bank_line(bigint,text)'::regprocedure);
  if position('v_doc := next_doc_no(v_prefix, b.txn_date);' in d) = 0 then raise exception 'tick_bank_line body not as expected'; end if;
  execute replace(d, 'v_doc := next_doc_no(v_prefix, b.txn_date);',
    'v_doc := case v_prefix when ''MCW'' then next_mcw_no(b.unit_id, b.txn_date) else next_doc_no(v_prefix, b.txn_date) end;');
end $$;
