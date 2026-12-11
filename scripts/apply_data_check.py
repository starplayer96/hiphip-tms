#!/usr/bin/env python3
"""Turn the answered data-check rows into SQL that runs after the Master Log seed.

  python3 scripts/apply_data_check.py
    reads  data_in/data_check_answers.xlsx      (Kelly's data-check sheet, downloaded from Drive)
           data_in/payer_aliases_dec2026.csv     (payers confirmed on the Dec 2026 bank-lines sheet)
    writes supabase/seed/data_check_answers.sql
           supabase/seed/data_check_report.md   (what was loaded, what was skipped and why)

Only rows with a clear answer are loaded. Anything marked "Yes" under "Still needs Kelly?", a CONFLICT,
or NOT FOUND is left out and listed in the report. data_in/ holds real names: keep it out of git and tests.
"""
import csv, re, sys, datetime
from pathlib import Path
import openpyxl

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'data_in' / 'data_check_answers.xlsx'
ALIASES = ROOT / 'data_in' / 'payer_aliases_dec2026.csv'
OUT = ROOT / 'supabase' / 'seed' / 'data_check_answers.sql'
REPORT = ROOT / 'supabase' / 'seed' / 'data_check_report.md'
SET_BY = 'Kelly (data check 11 Dec 2026)'
GO_LIVE = '2027-01-01'

sql, loaded, skipped = [], {}, {}

def q(v):
    if v is None or v == '':
        return 'null'
    return "'" + str(v).replace("'", "''") + "'"

def unit_id(code):
    return f"(select id from unit where code = {q(code)})"

def note(tab, msg, ok=True):
    (loaded if ok else skipped).setdefault(tab, []).append(msg)

def rows(ws):
    hdr = [c.value for c in ws[1]]
    for r in ws.iter_rows(min_row=2, values_only=True):
        if any(v not in (None, '') for v in r):
            yield dict(zip(hdr, r))

def needs_kelly(v):
    return str(v or '').strip().lower().startswith('yes')

wb = openpyxl.load_workbook(SRC, data_only=True)

# ---------------------------------------------------------------- TMS rates
sql.append('-- TMS rates (in force from go-live)')
for r in rows(wb['TMS rates']):
    unit, ans = r['Unit'], str(r['Rate to load (answer)'] or '').strip()
    if not ans:
        note('TMS rates', f'{unit}: no answer', False); continue
    if ans.upper() == 'EXCLUDED':
        sql.append(f"update unit set managed = false, excluded_reason = 'Director unit (excluded per Kelly)' where code = {q(unit)};")
        note('TMS rates', f'{unit}: excluded (director unit)'); continue
    if 'owned by hip hip' in ans.lower():
        sql.append(f"update unit set managed = false, excluded_reason = 'Owned by Hip Hip Management (no outside owner, no TMS)' where code = {q(unit)};")
        note('TMS rates', f'{unit}: excluded (owned by Hip Hip)'); continue
    if 'hooray' in ans.lower():
        sql.append(f"update unit set managed = false, excluded_reason = 'Managed under the Hooray Management agreement (10% billed by Hooray, not Hip Hip)' where code = {q(unit)};")
        note('TMS rates', f'{unit}: excluded (Hooray agreement)'); continue
    m = re.match(r'(\d+(?:\.\d+)?)% of rent(?:, cap RM([\d,\.]+)|, no cap)?', ans)
    if not m:
        note('TMS rates', f'{unit}: answer not understood ({ans})', False); continue
    rate = float(m.group(1)) / 100
    cap = m.group(2).replace(',', '') if m.group(2) else None
    reason = f"Data check: {ans}. {str(r.get('Evidence / note (checked 11 Dec 2026)') or '')[:160]}".strip()
    sql.append(f"insert into tms_rule(unit_id, effective_from, rate, cap, reason, set_by) values ({unit_id(unit)}, '{GO_LIVE}', {rate:.4f}, {cap or 'null'}, {q(reason)}, {q(SET_BY)})"
               f" on conflict (unit_id, effective_from) do update set rate = excluded.rate, cap = excluded.cap, reason = excluded.reason, set_by = excluded.set_by;")
    note('TMS rates', f'{unit}: {ans}')

# ---------------------------------------------------------------- SQL Account codes (one unit = one 300- code)
sql.append('\n-- SQL Account customer codes, per unit')

def split_codes(text, prefix):
    """'300-A0016 (B18-07); 300-D0006 (B18-08)' -> [('300-A0016', 'B18-07'), ...]; a lone code -> [(code, None)]"""
    out = []
    for part in re.split(r';', text or ''):
        m = re.match(r'\s*(' + prefix + r'-[A-Z0-9]+)\s*(?:\(([^)]*)\))?', part.strip())
        if m:
            out.append((m.group(1), m.group(2)))
    return out

def key_units(key, units):
    if key is None:
        return units
    k = re.sub(r'\b(only|all \d+ units)\b', '', key, flags=re.I).strip()
    hits = []
    for piece in re.split(r'\s*&\s*|\s+and\s+', k):
        piece = piece.strip()
        if not piece:
            continue
        hits += [u for u in units if u == piece or u.startswith(piece + ' ') or u.upper().startswith(piece.upper() + ' ')]
    return sorted(set(hits)) if hits else ([] if len(units) > 1 else units)

sql_codes = {}
for r in rows(wb['Owner codes']):
    units = [u.strip() for u in re.split(r',\s*(?=[A-Z0-9])', str(r['Units'] or '')) if u.strip()]
    code_txt, rent_txt, src = str(r['300- code'] or ''), str(r['305- code (if any)'] or ''), str(r.get('Source / note (checked 11 Dec 2026)') or '')
    who = r['Owner']
    if 'CONFLICT' in src.upper() or 'NOT FOUND' in code_txt.upper() or 'EXCLUDED' in code_txt.upper():
        note('Owner codes', f'{who} ({", ".join(units)}): {code_txt[:60]} – {"conflict" if "CONFLICT" in src.upper() else "not loaded"}', False); continue
    # the 'see folder' row lists one code for one of two units
    for code, key in split_codes(code_txt, '300'):
        if key is None and len(units) > 1 and not units[0].startswith('3 units'):
            # one combined code for several units only when the note says so
            note('Owner codes', f'{who}: {code} given once for {len(units)} units – not loaded', False); continue
        targets = key_units(key, units)
        if len(targets) != 1 and not (key and 'all' in key.lower()):
            note('Owner codes', f'{who}: {code} ({key}) – could not tie to one unit', False); continue
        for u in targets:
            sql_codes.setdefault(u, []).append(code)
    for code, key in split_codes(rent_txt, '305'):
        targets = units if key is None else key_units(key, units)
        if units and units[0].startswith('3 units'):
            targets = units
        for u in targets:
            sql.append(f"update unit set rent_code = {q(code)} where code = {q(u)};")
            note('Owner codes', f'{u}: rent code {code}')

for u, codes in sql_codes.items():
    if len(set(codes)) == 1:
        sql.append(f"update unit set sql_code = {q(codes[0])} where code = {q(u)};")
        note('Owner codes', f'{u}: {codes[0]}')
    else:   # e.g. two houses kept as one Master Log unit: split the unit first
        note('Owner codes', f'{u}: {len(set(codes))} codes ({", ".join(codes)}) for one Master Log unit – split the unit first', False)

# ---------------------------------------------------------------- TNB accounts
sql.append('\n-- TNB accounts: confirmed to a unit, or not Hip Hip TMS')
for r in rows(wb['TNB accounts']):
    acct, nick, ans = str(r['TNB account'] or '').strip(), r['myTNB nickname'], str(r['Answer'] or '')
    if ans.startswith('Confirmed'):
        sql.append(f"update unit set tnb_account = {q(acct)} where code = {q(r['Unit'])};")
        note('TNB accounts', f"{r['Unit']}: {acct} confirmed")
    elif ans.lower().startswith('ignore'):
        sql.append(f"insert into ignored_utility_account(account, label, reason) values ({q(acct)}, {q(nick)}, 'Not under Hip Hip TMS (Kelly, data check 11 Dec 2026)') on conflict do nothing;")
        note('TNB accounts', f'{acct} {nick}: ignored')
    else:
        note('TNB accounts', f'{acct} {nick}: {ans[:70]}', False)

# ---------------------------------------------------------------- Units
sql.append('\n-- Units: whole unit or room rental')
for r in rows(wb['Units']):
    unit, issue, ans = r['Unit'], str(r['Issue'] or ''), str(r['Answer'] or '')
    if needs_kelly(r.get('Still needs Kelly?')):
        note('Units', f'{unit}: {issue}', False); continue
    if issue.startswith('Room rental or whole'):
        flag = 'true' if ans.lower().startswith('room') else 'false' if ans.lower().startswith('whole') else None
        if flag:
            sql.append(f"update unit set is_room_rental = {flag} where code = {q(unit)};")
            note('Units', f'{unit}: {"room rental" if flag == "true" else "whole unit"}')
    elif unit == 'B08-13 Suria Mas' and 'R4 occupied' in ans:
        m = re.search(r'R4 occupied: ([^(]+)\(RM(\d+)', ans)
        if m:
            name, rent = m.group(1).strip(), m.group(2)
            sql.append(f"insert into room(unit_id, label) values ({unit_id(unit)}, 'Room 4') on conflict do nothing;")
            sql.append(f"insert into tenant(full_name) select {q(name)} where not exists (select 1 from tenant where full_name = {q(name)});")
            sql.append(f"insert into tenancy(id, room_id, tenant_id, agreed_rent, notes) select 'TY-B0813-R4-01', m.id, (select id from tenant where full_name = {q(name)}), {rent},"
                       f" 'Data check 11 Dec 2026: only R4 occupied (10 months). Dates and deposit not on file; deposit RM650 seen 19/01/2026.'"
                       f" from room m where m.unit_id = {unit_id(unit)} and m.label = 'Room 4' on conflict do nothing;")
            note('Units', f'{unit}: Room 4 tenancy added (RM{rent}); dates still unknown')
    else:
        note('Units', f'{unit}: {issue} – noted', True)

# ---------------------------------------------------------------- Tenancies
sql.append('\n-- Tenancies: holdovers, dates and deposits that were answered')
def dmy(s):
    m = re.search(r'(\d{2})/(\d{2})/(\d{4})', s)
    return f'{m.group(3)}-{m.group(2)}-{m.group(1)}' if m else None
MONTHS = {m: i for i, m in enumerate(['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'], 1)}
def mon_year(s):
    m = re.search(r'\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{4})', s)
    return (int(m.group(2)), MONTHS[m.group(1).lower()]) if m else None
def first_of_next(y, mth):
    return f'{y + (mth == 12)}-{1 if mth == 12 else mth + 1:02d}-01'

for r in rows(wb['Tenancies']):
    ty, issue, ans = r['Tenancy'], str(r['Issue'] or ''), str(r['Answer'] or '')
    if needs_kelly(r.get('Still needs Kelly?')):
        note('Tenancies', f'{ty}: {issue}', False); continue
    tag = f"Data check 11 Dec 2026: {ans[:120]}"
    if issue.startswith('Ended') and re.match(r'(Continuing|Renewed)', ans):
        end = dmy(issue)
        sql.append(f"update tenancy set holdover_since = date {q(end)} + 1, notes = coalesce(notes || ' | ', '') || {q(tag)} where id = {q(ty)};")
        note('Tenancies', f'{ty}: running on after {end} (holdover)')
    elif issue == 'No end date':
        d = dmy(ans)
        if d and 'rolling' in ans:     # "31/03/2024 (last extension on file); rolling since"
            sql.append(f"update tenancy set end_date = {q(d)}, holdover_since = date {q(d)} + 1, notes = coalesce(notes || ' | ', '') || {q(tag)} where id = {q(ty)} and end_date is null;")
            note('Tenancies', f'{ty}: ended {d}, rolling since (holdover)')
        elif d:
            sql.append(f"update tenancy set end_date = {q(d)} where id = {q(ty)} and end_date is null;")
            note('Tenancies', f'{ty}: end date {d}')
        elif 'rolling' in ans and mon_year(ans):
            y, mth = mon_year(ans)
            sql.append(f"update tenancy set holdover_since = {q(first_of_next(y, mth))}, notes = coalesce(notes || ' | ', '') || {q(tag)} where id = {q(ty)};")
            note('Tenancies', f'{ty}: rolling since about {first_of_next(y, mth)}')
        else:
            note('Tenancies', f'{ty}: end date answer not understood', False)
    elif issue == 'No start date':
        d = dmy(ans)
        if not d and mon_year(ans):
            y, mth = mon_year(ans); d = f'{y}-{mth:02d}-01'
        if d:
            sql.append(f"update tenancy set start_date = {q(d)}, notes = coalesce(notes || ' | ', '') || {q('start date approx. (data check)')} where id = {q(ty)} and start_date is null;")
            note('Tenancies', f'{ty}: start date {d}{" (approx.)" if "pprox" in ans else ""}')
        else:
            note('Tenancies', f'{ty}: start date answer not understood', False)
    elif issue == 'No deposit amount':
        m = re.match(r'RM([\d,]+(?:\.\d+)?)', ans)
        if m:
            amt = m.group(1).replace(',', '')
            sql.append(f"update tenancy set security_deposit = {amt} where id = {q(ty)} and security_deposit = 0;")
            note('Tenancies', f'{ty}: deposit RM{amt}')
    else:
        note('Tenancies', f'{ty}: {issue} – not loaded', False)

# ---------------------------------------------------------------- Payers confirmed on the bank-lines sheet
sql.append('\n-- Payers confirmed on the Dec 2026 bank-lines sheet (matching uses these first)')
with open(ALIASES, newline='') as f:
    for a in csv.DictReader(f):
        uid = unit_id(a['unit']) if a['unit'] else 'null'
        sql.append("insert into payer_alias(payer, note_hint, category_code, unit_id, room_label, tenancy_id, unit_text, source) values "
                   f"({q(a['payer'])}, {q(a['note_hint'])}, {q(a['category'])}, {uid}, {q(a['room'])}, {q(a['tenancy'])}, {q(a['unit_text'] or None)}, 'bank-lines sheet Dec 2026')"
                   " on conflict (payer, note_hint) do nothing;")
        note('Payers', f"{a['payer']}{' [' + a['note_hint'] + ']' if a['note_hint'] else ''} → {a['unit'] or a['unit_text']} {a['room']}".strip())

stamp = datetime.datetime.now().strftime('%Y-%m-%d %H:%M')
OUT.write_text(f"-- Generated by scripts/apply_data_check.py ({stamp}). Run after master_log_seed.sql.\nbegin;\n" + '\n'.join(sql) + "\ncommit;\n")
rep = [f'# Data check loaded ({stamp})', '']
for tab in ['TMS rates', 'Owner codes', 'TNB accounts', 'Units', 'Tenancies', 'Payers']:
    rep.append(f'## {tab}: {len(loaded.get(tab, []))} loaded, {len(skipped.get(tab, []))} left for Kelly')
    rep += [f'- {x}' for x in loaded.get(tab, [])]
    if skipped.get(tab):
        rep.append(''); rep.append('Left for Kelly:')
        rep += [f'- {x}' for x in skipped[tab]]
    rep.append('')
REPORT.write_text('\n'.join(rep))
for tab in ['TMS rates', 'Owner codes', 'TNB accounts', 'Units', 'Tenancies', 'Payers']:
    print(f'{tab}: {len(loaded.get(tab, []))} loaded, {len(skipped.get(tab, []))} left')
