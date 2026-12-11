// myTNB account list matching (0008). Run: node tests/test_tnb.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { readFirstSheet, parseTnbAccountList } from '../web/lib/xlsx-lite.mjs';

const root = new URL('..', import.meta.url).pathname;
const db = new PGlite();
const read = p => readFileSync(root + p, 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m); } };
const one = async (sql, args) => (await db.query(sql, args)).rows[0];
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth; create function auth.jwt() returns jsonb language sql stable as $$ select null::jsonb $$;`);
for (const f of ['supabase/migrations/0001_core.sql', 'supabase/migrations/0002_reference_data.sql', 'supabase/migrations/0003_stage1_workflow.sql',
                 'supabase/seed/master_log_seed.sql', 'supabase/migrations/0004_supabase_access.sql', 'supabase/migrations/0008_tnb_account_list.sql']) await db.exec(read(f));

const u = await one(`select id, code, regexp_replace(tnb_account,'\\D','','g') acct from unit where tnb_account is not null and managed order by id limit 1`);
const u2 = await one(`select regexp_replace(tnb_account,'\\D','','g') acct from unit where tnb_account is not null and managed and id <> $1 order by id limit 1`, [u.id]);
const line = (amt, ref) => ({ txn_date: '2027-01-04', description: 'GIRO PYMT-ATM/EFT · TENAGA NASIONAL BERHAD (T', reference: ref, direction: 'OUT', amount: amt });
await db.query(`select * from import_bank_lines('jan.csv','t',$1)`, [JSON.stringify([line('201.60', '1'), line('150.00', '2'), line('99.99', '3')])]);
ok(Number((await one(`select count(*) n from bank_line where status='Needs attention' and unit_id is null`)).n) === 3, 'TNB lines start without a unit (bank shows no account number)');

const r = await one(`select * from import_tnb_list('2027-01-03','t',$1)`, [JSON.stringify([
  { account: u.acct, nickname: 'x', payable: 201.60 },
  { account: u2.acct, nickname: 'y', payable: 150.00 }, { account: '210000000001', nickname: 'z', payable: 150.00 },
])]);
ok(r.saved === 3 && r.matched === 1, `list saved (${r.saved}) and one line matched (${r.matched})`);
const m = await one(`select status, unit_id, category_code, match_note from bank_line where reference='1'`);
ok(m.status === 'Waiting for tick' && m.unit_id === u.id && m.category_code === 'bill_paid_for_owner', `RM201.60 matched to ${u.code}: ${m.match_note}`);
ok((await one(`select status, unit_id from bank_line where reference='2'`)).unit_id === null, 'two accounts owing the same amount: left for staff');
ok((await one(`select unit_id from bank_line where reference='3'`)).unit_id === null, 'no account owing that amount: left for staff');
const old = await one(`select * from import_tnb_list('2026-12-01','t',$1)`, [JSON.stringify([{ account: u2.acct, nickname: 'y', payable: 99.99 }])]);
ok(old.matched === 0, 'a list older than 14 days before the payment is not used');

const rows = await readFirstSheet(new Uint8Array(await (await import('node:fs')).readFileSync(root + 'tests/fixtures/mytnb_list_sample.xlsx')));
const accts = parseTnbAccountList(rows);
ok(accts.length === 3 && accts[0].account === '210029648906' && accts[1].payable === 1039 && accts[2].account === '210046329200', 'reads the myTNB Excel export (numbers with commas, names after the account number)');

console.log(`\n${pass} passed, ${fail} failed`);
