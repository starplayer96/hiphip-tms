// Undo a tick, credit notes, archive/delete units (0013). Run: node tests/test_undo.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname;
const db = new PGlite();
const read = p => readFileSync(root + p, 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m); } };
const one = async (sql, args) => (await db.query(sql, args)).rows[0];
const err = async (sql, args) => { try { await db.query(sql, args); return null; } catch (e) { return e.message; } };
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth; create function auth.jwt() returns jsonb language sql stable as $$ select null::jsonb $$;`);
for (const f of ['0001_core', '0002_reference_data', '0003_stage1_workflow']) await db.exec(read(`supabase/migrations/${f}.sql`));
await db.exec(read('supabase/seed/master_log_seed.sql'));
for (const f of ['0004_supabase_access', '0010_repairs', '0011_mcw_numbers', '0013_undo_credit_archive']) await db.exec(read(`supabase/migrations/${f}.sql`));

const u = await one(`select u.id, u.code from unit u where managed and exists (select 1 from room r where r.unit_id=u.id) order by id limit 1`);
const imp = async (ref, amt, date = '2027-01-08', dir = 'OUT') => {
  await db.query(`select * from import_bank_lines($1,'t',$2)`, [ref + '.csv', JSON.stringify([{ txn_date: date, description: 'TEST ' + ref, reference: ref, direction: dir, amount: amt }])]);
  return (await one(`select id from bank_line where reference=$1`, [ref])).id;
};

// a bill paid for the owner, ticked, then undone
const l1 = await imp('u1', '88.00');
await db.query(`select set_bank_line($1,'repair_paid',$2,null,null,null)`, [l1, u.id]);
const d1 = (await one(`select tick_bank_line($1,'acc') d`, [l1])).d;
ok(!!(await one(`select 1 x from owner_charge where doc_no=$1`, [d1])), `ticked: ${d1} charged`);
ok((await err(`select undo_bank_line($1,' ','acc')`, [l1]))?.includes('reason'), 'undo needs a reason');
const msg = (await one(`select undo_bank_line($1,'wrong unit','acc') m`, [l1])).m;
ok(!(await one(`select 1 x from owner_charge where doc_no=$1`, [d1])) && (await one(`select status from bank_line where id=$1`, [l1])).status === 'Waiting for tick', `undone: charge gone, line back to waiting (${msg})`);
ok(!!(await one(`select 1 x from doc_void where doc_no=$1 and reason='wrong unit'`, [d1])), `${d1} kept in the cancelled numbers list`);
const d1b = (await one(`select tick_bank_line($1,'acc') d`, [l1])).d;
ok(d1b !== d1, `ticked again gets a NEW number ${d1b} (old one never reused)`);

// a closed month cannot be undone
const l2 = await imp('u2', '50.00', '2026-11-05');
await db.query(`select set_bank_line($1,'repair_paid',$2,null,null,null)`, [l2, u.id]);
await db.query(`select tick_bank_line($1,'acc')`, [l2]);
await db.query(`insert into month_lock(period, locked_by) values ('2026-11-01','t')`);
ok((await err(`select undo_bank_line($1,'oops','acc')`, [l2]))?.includes('credit note'), 'closed month: undo refused, points to a credit note');

// credit note on the November charge, dated in the current month
const c2 = await one(`select id, amount from owner_charge where bank_line_id=$1`, [l2]);
ok((await err(`select credit_note($1,60,'too much','acc')`, [c2.id]))?.includes('left to credit'), 'cannot credit more than the charge');
const cn = (await one(`select credit_note($1,20,'contractor discount','acc') d`, [c2.id])).d;
const cnr = await one(`select amount, period, kind from owner_charge where doc_no=$1`, [cn]);
ok(/^CN-\d{4}-\d{3}$/.test(cn) && Number(cnr.amount) === -20 && cnr.kind === 'credit_note', `credit note ${cn} for RM20 (stored as -20)`);
const sl = await one(`select money_in, money_out from statement_lines($1,$2) where doc_no=$3`, [u.id, cnr.period, cn]);
ok(Number(sl.money_in) === 20 && sl.money_out === null, 'statement shows the credit note as money in');
ok((await err(`select credit_note($1,31,'again','acc')`, [c2.id]))?.includes('RM30'), 'only the rest (RM30) can still be credited');

// rent receipt undo removes receipt + lines
const t = await one(`select t.id from tenancy t join room r on r.id=t.room_id where tenancy_running(t, '2027-01-08') limit 1`);
if (t) {
  await db.query(`select generate_rent_roll('2027-01-01')`).catch(() => {});
  const owed = await one(`select owed from v_arrears where tenancy_id=$1 order by period limit 1`, [t.id]);
  if (owed) {
    const l3 = await imp('u3', Number(owed.owed).toFixed(2), '2027-01-09', 'IN');
    await db.query(`update bank_line set category_code='rent_received', tenancy_id=$2, unit_id=(select r.unit_id from tenancy t join room r on r.id=t.room_id where t.id=$2), status='Waiting for tick' where id=$1`, [l3, t.id]);
    const or = (await one(`select tick_bank_line($1,'acc') d`, [l3])).d;
    await db.query(`select undo_bank_line($1,'payer was someone else','acc')`, [l3]);
    ok(!(await one(`select 1 x from receipt where doc_no=$1`, [or])) && !!(await one(`select 1 x from doc_void where doc_no=$1`, [or])), `rent receipt ${or} undone and kept as cancelled`);
  }
}

// units: delete only when there is no history
const fresh = await one(`insert into unit(code, managed) values ('Z99-99 Test', true) returning id`);
await db.query(`insert into room(unit_id,label) values ($1,'Whole')`, [fresh.id]);
ok((await err(`select delete_unit($1)`, [u.id]))?.includes('archived'), `${u.code} has history: delete refused`);
await db.query(`select delete_unit($1)`, [fresh.id]);
ok(!(await one(`select 1 x from unit where id=$1`, [fresh.id])), 'unit with no history deleted');
const o = await one(`insert into owner(display_name, legal_name) values ('X (Y)','X') returning id`);
await db.query(`select delete_owner($1)`, [o.id]);
ok(!(await one(`select 1 x from owner where id=$1`, [o.id])), 'owner with no units deleted');

console.log(`\n${pass} passed, ${fail} failed`);
