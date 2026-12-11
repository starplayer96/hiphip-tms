// Loads the schema and the Master Log seed into an in-memory PostgreSQL and checks the agreed rules.
// Run: node tests/test_db.mjs   (from the project folder)
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const db = new PGlite();
const read = p => readFileSync(root + p, 'utf8');
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const throws = async (sql, p) => { try { await db.query(sql, p); return false; } catch { return true; } };

await db.exec(read('supabase/migrations/0001_core.sql'));
await db.exec(read('supabase/migrations/0002_reference_data.sql'));
await db.exec(read('supabase/migrations/0003_stage1_workflow.sql'));
await db.exec(read('supabase/seed/master_log_seed.sql'));
const summary = JSON.parse(read('reports/import_summary.json'));

console.log('Import counts');
for (const [t, k] of [['unit', 'units'], ['owner', 'owners'], ['room', 'rooms'], ['tenancy', 'tenancies'], ['legacy_log', 'legacy_log_lines']]) {
  const r = await one(`select count(*)::int n from ${t}`);
  ok(r.n === summary[k], `${t}: ${r.n} rows`);
}
const legacy = await one(`select sum(credit)::numeric c, sum(debit)::numeric d from legacy_log`);
console.log(`  info Master Log history: credit RM${legacy.c}, debit RM${legacy.d}`);

console.log('Rent roll and TMS on agreed rent');
// B29-12 test tenancies: five rooms at the agreed rents used in the prototype
const b29 = (await one(`select id from unit where code='B29-12 Paradiso'`)).id;
await db.exec(`
  insert into room(unit_id,label) values (${b29},'Room 1'),(${b29},'Room 2'),(${b29},'Room 3'),(${b29},'Room 4'),(${b29},'Room 5') on conflict do nothing;
  insert into tenant(full_name) values ('Test tenant');
  insert into tenancy(id,room_id,tenant_id,start_date,end_date,agreed_rent,rent_due_day)
  select 'TEST-B2912-'||label, r.id, (select max(id) from tenant), '2026-12-01','2027-11-30',
         case label when 'Room 1' then 800 when 'Room 2' then 750 when 'Room 3' then 600 when 'Room 4' then 700 else 750 end, 5
  from room r where unit_id=${b29} and label like 'Room %';
`);
const made = await one(`select sum(generate_rent_due(id,'2027-01-01'))::int n from tenancy where id like 'TEST-B2912-%'`);
ok(made.n === 10, `rent-due lines created for Dec and Jan: ${made.n}`);
const again = await one(`select sum(generate_rent_due(id,'2027-01-01'))::int n from tenancy where id like 'TEST-B2912-%'`);
ok(again.n === 0, 'running it again creates no duplicates');

let t = await one(`select * from tms_amount(${b29},'2027-01-01')`);
ok(Number(t.agreed_rent) === 3600, `agreed rent for the month: RM${t.agreed_rent}`);
console.log(`  info B29-12 TMS rule from Master Log: ${Number(t.rate) * 100}% -> RM${t.fee}`);
await db.exec(`insert into tms_rule(unit_id,effective_from,rate,cap,reason,set_by) values (${b29},'2027-02-01',0.10,300,'Agreement: 10%, max RM300','Kelly')`);
t = await one(`select * from tms_amount(${b29},'2027-02-01')`);
ok(Number(t.raw) === 0, 'Feb has no rent-due yet, so TMS is 0');
await db.query(`select generate_rent_due(id,'2027-02-01') from tenancy where id like 'TEST-B2912-%'`);
t = await one(`select * from tms_amount(${b29},'2027-02-01')`);
ok(Number(t.raw) === 360 && Number(t.fee) === 300, `Feb TMS 10% x 3,600 = ${t.raw}, capped -> ${t.fee}`);
ok(await throws(`insert into tms_rule(unit_id,effective_from,rate,reason,set_by) values (${b29},'2027-03-01',0.05,'  ','x')`), 'a rate change without a reason is refused');

console.log('Part month');
await db.exec(`insert into tenancy(id,room_id,tenant_id,start_date,end_date,agreed_rent) values ('TEST-MID',(select id from room where unit_id=${b29} and label='Room 1'),(select max(id) from tenant),'2027-01-15','2028-01-14',1700)`);
await db.query(`select generate_rent_due('TEST-MID','2027-02-01')`);
const pm = await db.query(`select period, amount from rent_due where tenancy_id='TEST-MID' order by period`);
ok(Number(pm.rows[0].amount) === 932.26 && Number(pm.rows[1].amount) === 1700, `move-in 15 Jan: Jan RM${pm.rows[0].amount} (17/31 days), Feb RM${pm.rows[1].amount}`);
await db.exec(`delete from rent_due where tenancy_id='TEST-MID'; delete from tenancy where id='TEST-MID';`);

console.log('Receipts, arrears and the payout rule');
await db.exec(`
  insert into opening_balance(unit_id,as_of,amount,confirmed_by,confirmed_at) values (${b29},'2027-01-01',-1910,'Kelly',now());
  insert into receipt(unit_id,received_on,total,payer_name,created_by) values (${b29},'2027-01-05',3500,'Five tenants (test)','test');
  insert into receipt_line(receipt_id,fee_code,amount,period,rent_due_id)
  select (select max(id) from receipt),'rent', case when t.id like '%Room 4' then 600 else d.amount end,'2027-01-01',d.id
  from rent_due d join tenancy t on t.id=d.tenancy_id where t.id like 'TEST-B2912-%' and d.period='2027-01-01';
`);
let arr = await db.query(`select room, owed from v_arrears where unit_id=${b29} and period='2027-01-01'`);
ok(arr.rows.length === 1 && arr.rows[0].room === 'Room 4' && Number(arr.rows[0].owed) === 100, 'Room 4 paid RM600 of RM700: shows RM100 owed');
// Tenant deducted an approved repair: record it against the rent, and as an owner charge
await db.exec(`
  insert into receipt(unit_id,received_on,total,payer_name,created_by) values (${b29},'2027-01-07',100,'Room 4 tenant (repair deducted)','test');
  insert into receipt_line(receipt_id,fee_code,amount,period,rent_due_id)
  select (select max(id) from receipt),'tenant_paid_repair',100,'2027-01-01',d.id from rent_due d where d.tenancy_id='TEST-B2912-Room 4' and d.period='2027-01-01';
  insert into owner_charge(unit_id,period,kind,description,amount,created_by) values (${b29},'2027-01-01','tenant_paid_repair','Room 4 aircond repair paid by tenant',100,'test');
`);
arr = await db.query(`select * from v_arrears where unit_id=${b29} and period='2027-01-01'`);
ok(arr.rows.length === 0, 'after the approved repair deduction, nothing is owed');
const tmsJan = (await one(`select fee from tms_amount(${b29},'2027-01-01')`)).fee;
await db.query(`insert into owner_charge(unit_id,period,kind,description,amount,doc_no,created_by) values ($1,'2027-01-01','tms','TMS Jan 27',$2,next_doc_no('TMS','2027-01-20'),'test')`, [b29, tmsJan]);
await db.exec(`insert into owner_charge(unit_id,period,kind,description,amount,created_by) values
  (${b29},'2027-01-01','repair','MCW Room 2 tap',180,'test'),(${b29},'2027-01-01','maintenance','Maintenance & sinking JAN 27',474.56,'test'),(${b29},'2027-01-01','utility','TNB DEC 26',238.40,'test')`);
let m = await one(`select * from unit_month(${b29},'2027-01-01')`);
console.log(`  info Jan: opening ${m.opening}, in ${m.total_in}, out ${m.total_out}, payout ${m.payout}, closing ${m.closing}`);
const expectAvail = -1910 + 3600 - (100 + Number(tmsJan) + 180 + 474.56 + 238.40);
ok(Math.abs(Number(m.available) - expectAvail) < 0.005, 'available = opening + rent - all charges');
const r2 = x => Math.round(x * 100) / 100;
ok(Number(m.payout) === r2(Math.max(expectAvail, 0)) && Number(m.closing) === r2(Math.min(expectAvail, 0)), 'payout only what is above zero; otherwise the owner owes and it carries forward');

console.log('Controls');
const d1 = await one(`select next_doc_no('TMS','2027-01-20') a, next_doc_no('TMS','2027-01-21') b, next_doc_no('OR','2027-01-05') c`);
ok(d1.a === 'TMS-2701/0002' && d1.b === 'TMS-2701/0003', `TMS numbers run on: ${d1.a}, ${d1.b}`);
ok(d1.c === 'OR/27/01/001', `OR format: ${d1.c}`);
ok(await throws(`insert into owner_charge(unit_id,period,kind,description,amount,doc_no,created_by) values (${b29},'2027-01-01','tms','dup',1,'TMS-2701/0001','t')`), 'a reused document number is refused');
ok(await throws(`insert into owner_charge(unit_id,period,kind,description,amount,created_by) values (${b29},'2027-01-01','adjustment','fix',5,'t')`), 'an adjustment without a reason is refused');
await db.exec(`insert into payout(unit_id,period,amount) values (${b29},'2027-01-01',100)`);
ok(await throws(`insert into payout(unit_id,period,amount) values (${b29},'2027-01-01',100)`), 'the same month cannot be paid out twice');
await db.exec(`insert into month_lock(period,locked_by) values ('2027-01-01','Kelly')`);
ok(await throws(`insert into owner_charge(unit_id,period,kind,description,amount,created_by) values (${b29},'2027-01-01','other','late',1,'t')`), 'January is locked: new January charges are refused');
ok(!(await throws(`insert into owner_charge(unit_id,period,kind,description,amount,reason,created_by) values (${b29},'2027-02-01','adjustment','Correction of JAN',5,'Late TNB bill','t')`)), 'the correction goes into February as an adjustment');
await db.exec(`insert into bank_import(file_name,imported_by,row_count) values ('test.csv','t',1)`);
await db.exec(`insert into bank_line(import_id,txn_date,description,direction,amount,dedupe_key) values (1,'2027-01-21','JOMPAY IWK','OUT',48,'k1')`);
ok(await throws(`insert into bank_line(import_id,txn_date,description,direction,amount,dedupe_key) values (1,'2027-01-21','JOMPAY IWK','OUT',48,'k1')`), 'importing the same bank line twice is refused');
ok(await throws(`update bank_line set status='Posted' where dedupe_key='k1'`), 'a bank line without a category cannot be ticked');
const aud = await one(`select count(*)::int n from audit_log`);
ok(aud.n > 0, `audit log is recording changes (${aud.n} entries)`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
