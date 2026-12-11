// Repairs / MCW (0010). Run: node tests/test_repairs.mjs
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
for (const f of ['supabase/migrations/0001_core.sql', 'supabase/migrations/0002_reference_data.sql', 'supabase/migrations/0003_stage1_workflow.sql',
                 'supabase/seed/master_log_seed.sql', 'supabase/migrations/0004_supabase_access.sql', 'supabase/migrations/0010_repairs.sql', 'supabase/migrations/0011_mcw_numbers.sql']) await db.exec(read(f));

const u = await one(`select id, code from unit where managed order by id limit 1`);
const charges = async () => Number((await one(`select count(*) n from owner_charge where unit_id=$1 and kind='repair'`, [u.id])).n);

// Hip Hip pays the contractor RM300, handling fee RM30
const j = await one(`insert into repair_job(unit_id, description, contractor, cost, markup, payer, status, created_by) values ($1,'Aircond gas top-up','ABC Aircon',300,30,'hiphip','reported','cs') returning id`, [u.id]);
ok((await err(`select invoice_repair($1,'acc')`, [j.id]))?.includes('owner must approve'), 'cannot invoice before the owner approves');
await db.query(`update repair_job set status='approved', owner_approved_on=current_date, approval_note='WhatsApp' where id=$1`, [j.id]);
const doc = (await one(`select invoice_repair($1,'acc') d`, [j.id])).d;
const c = await one(`select amount, description from owner_charge where doc_no=$1`, [doc]);
ok(/^MCW-\d{4}-(DE|JB|KL)01$/.test(doc) && Number(c.amount) === 330, `owner invoiced ${doc} RM${c.amount} (price + handling fee): ${c.description}`);

// contractor paid from the bank: matched to the job by unit and amount, no second charge
await db.query(`select * from import_bank_lines('jan.csv','t',$1)`, [JSON.stringify([{ txn_date: '2027-01-08', description: 'DUITNOW TRSF DR · ABC AIRCON', reference: 'r1', direction: 'OUT', amount: '300.00' }])]);
const line = await one(`select id from bank_line where reference='r1'`);
await db.query(`select set_bank_line($1,'repair_paid',$2,null,null,null)`, [line.id, u.id]);
const before = await charges();
const posted = (await one(`select tick_bank_line($1,'acc') d`, [line.id])).d;
ok(posted === doc && (await charges()) === before, `contractor payment ticked against ${doc}, owner not charged twice`);
ok((await one(`select status from repair_job where id=$1`, [j.id])).status === 'paid', 'job marked paid');

// owner pays the contractor directly: only the handling fee is invoiced
const j2 = await one(`insert into repair_job(unit_id, description, cost, markup, payer, status, owner_approved_on, created_by) values ($1,'Door lock',200,20,'owner','approved',current_date,'cs') returning id`, [u.id]);
const d2 = (await one(`select invoice_repair($1,'acc') d`, [j2.id])).d;
ok(Number((await one(`select amount from owner_charge where doc_no=$1`, [d2])).amount) === 20 && (await one(`select status from repair_job where id=$1`, [j2.id])).status === 'closed', 'owner paid the contractor: only the RM20 handling fee invoiced, job closed');
const j3 = await one(`insert into repair_job(unit_id, description, cost, markup, payer, status, owner_approved_on, created_by) values ($1,'Tap',80,0,'tenant','approved',current_date,'cs') returning id`, [u.id]);
ok(/Nothing to invoice/.test((await one(`select invoice_repair($1,'acc') d`, [j3.id])).d), 'tenant paid (deducted from rent), no handling fee: nothing invoiced');

// a payment linked to a job not yet invoiced is refused
const j4 = await one(`insert into repair_job(unit_id, description, cost, payer, status, created_by) values ($1,'Water heater',450,'hiphip','waiting_owner','cs') returning id`, [u.id]);
await db.query(`select * from import_bank_lines('jan2.csv','t',$1)`, [JSON.stringify([{ txn_date: '2027-01-09', description: 'DUITNOW TRSF DR · HEATER CO', reference: 'r2', direction: 'OUT', amount: '450.00' }])]);
const l2 = await one(`select id from bank_line where reference='r2'`);
await db.query(`select link_repair_payment($1,$2)`, [l2.id, j4.id]);
ok((await err(`select tick_bank_line($1,'acc')`, [l2.id]))?.includes('invoice the owner'), 'paying a contractor before the owner is invoiced is refused');

// an ordinary repair payment with no job still charges the owner (old behaviour kept)
await db.query(`select * from import_bank_lines('jan3.csv','t',$1)`, [JSON.stringify([{ txn_date: '2027-01-10', description: 'DUITNOW TRSF DR · PLUMBER', reference: 'r3', direction: 'OUT', amount: '123.00' }])]);
const l3 = await one(`select id from bank_line where reference='r3'`);
await db.query(`select set_bank_line($1,'repair_paid',$2,null,null,null)`, [l3.id, u.id]);
const n0 = await charges();
await db.query(`select tick_bank_line($1,'acc')`, [l3.id]);
ok((await charges()) === n0 + 1, 'repair paid with no job: MCW charged at payment as before');

// MCW numbers by area: MCW-YYMM-XX##, restarting each month per area
const areaOf = async id => (await one(`select p.mcw_area a from unit u join project p on p.id=u.project_id where u.id=$1`, [id])).a;
const de = await one(`select u.id from unit u join project p on p.id=u.project_id where p.mcw_area='DE' limit 1`);
const jb = await one(`select u.id from unit u join project p on p.id=u.project_id where p.mcw_area='JB' limit 1`);
const a = (await one(`select next_mcw_no($1,'2026-01-15'::date) d`, [de.id])).d, b2 = (await one(`select next_mcw_no($1,'2026-01-20'::date) d`, [de.id])).d,
      c2 = (await one(`select next_mcw_no($1,'2026-01-20'::date) d`, [jb.id])).d, d4 = (await one(`select next_mcw_no($1,'2026-02-02'::date) d`, [de.id])).d;
ok(a === 'MCW-2601-DE01' && b2 === 'MCW-2601-DE02' && c2 === 'MCW-2601-JB01' && d4 === 'MCW-2602-DE01', `numbers: ${a}, ${b2}, ${c2}, ${d4}`);
ok((await one(`select mcw_area a from project where name ilike 'Almas%'`)).a === 'JB' && (await one(`select mcw_area a from project where name ilike 'Paradiso%'`)).a === 'JB'
   && (await one(`select mcw_area a from project where name ilike 'Neu Suites%'`)).a === 'KL', 'Almas and Paradiso are JB, Neu Suites is KL');
const est = await one(`select u.id from unit u join project p on p.id=u.project_id where p.mcw_area is null limit 1`);
if (est) ok((await err(`select next_mcw_no($1,current_date)`, [est.id]))?.includes('Set the MCW area'), 'project with no area: asks staff to set it');

console.log(`\n${pass} passed, ${fail} failed`);
