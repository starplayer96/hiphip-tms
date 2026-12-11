// Public Bank (PBe) export: reading the file and matching its lines. All names below are made up.
// Run: node tests/test_public_bank.mjs   (from the project folder)
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { parseBankFile } from '../web/lib/bank-file.mjs';

const root = new URL('..', import.meta.url).pathname;
const read = p => readFileSync(root + p, 'utf8');
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

// Same layout as the real export: account details, a blank line, the header, then ="..." text cells.
const q = s => `"=""${s}"""`;
const pad = (name, w) => name.padEnd(w, ' ');
const line = (date, ref, trn, dr, cr, refs) =>
  [q(date), q(ref), q(trn), dr, cr, ...[0, 1, 2, 3, 4, 5].map(i => q(refs[i] || ''))].join(',') + ',';
const file = [
  'Account Number:,0000000000', 'Account Name:,HIP HIP MANAGEMENT SDN. BHD.', 'Account Type:,CURRENT ACCOUNT',
  'From Date:,01/01/2027', 'To Date:,10/01/2027', 'Available Balance:,MYR 1000.00', 'Current Balance:,MYR 1000.00',
  'Generation Date:,10/01/2027', 'Generation Time:,10:00:00', 'Interest Paid YTD :,MYR 0.00', 'Interest Accrual :,MYR 0.00',
  'Hold Amount :,MYR 0.00', 'One Day Float :,MYR 0.00', 'Online Float :,MYR 0.00', 'OD Limit :,MYR 0.00', '',
  'Transaction Type :,All Transaction',
  'Trn. Date,Cheque No/Ref No,Transaction Description,Debit Amount,Credit Amount,Reference 1,Reference 2,Reference 3,Reference 4,Reference 5,Reference 6',
  line('02/01/2027', '000101', 'DUITNOW TRSF CR', '', '1200.00', [pad('ZARA BINTI ABDUL RAHMANIA', 25) + 'Fund transfer', 'sewa Jan 2027']),   // name cut at 25
  line('02/01/2027', '000102', 'TSFR FUND CR-ATM/EFT', '', '800.00', ['XXXXXX1234          OMAR A/L KUMARESAN', 'jan rental']),  // masked account
  line('03/01/2027', '000103', 'DUITNOW TRSF CR', '', '650.00', [pad('PAYER UNKNOWN', 25) + 'TZ0901 R2', 'Room Rental January']),       // unit + room
  line('03/01/2027', '000104', 'DUITNOW TRSF CR', '', '2000.00', [pad('ACME LETTINGS SDN. BHD.', 25) + 'MONTHLY RENTAL', 'S TZ09-02']),  // payer with two units
  line('03/01/2027', '000105', 'DUITNOW TRSF CR', '', '2000.00', [pad('ACME LETTINGS SDN. BHD.', 25) + 'MONTHLY RENTAL', 'S TZ09-03']),
  line('04/01/2027', '000106', 'DEP-ECP', '', '3000.00', ['IMEPS20270104000000000001', pad('ACME LETTINGS SDN. BHD.', 47) + 'HSB', 'IBG TRANSACTION X1']),
  line('04/01/2027', '000107', 'DR-ECP', '1119.00', '', ['2701040000000001', 'KUMPULAN WANG SIMPANAN PEKERJA / 1220270000000000 / NO DEFINE']),
  line('04/01/2027', '000108', 'DR-ECP', '58.00', '', ['2701040000000002', 'LEMBAGA HASIL DALAM NEGERI MAL / F1AC00000001 / NO DEFINE']),
  line('04/01/2027', '000109', 'DUITNOW TRSF DR', '1500.00', '', [pad('TEST STAFF ONE', 25) + 'SALARY DEC 2026']),
  line('04/01/2027', '000110', 'DUITNOW TRSF DR', '729.00', '', ['HIP HIP MANAGEMENT SDN BHAXIA ABC1234 HIRE PU', 'INSTALMENT   JAN 27']),
  line('04/01/2027', '000111', 'DUITNOW TRSF DR', '2000.00', '', ['HIP HIP MANAGEMENT SDN BHJAN 2027']),
  line('05/01/2027', '000112', 'HANDLING CHRG', '0.20', '', []),
  line('05/01/2027', '000113', 'DUITNOW TRSF DR', '1620.00', '', [pad('MR TEST OWNER', 25) + 'RENTAL REFUND NOV 20', 'TEST ZONE TZ 09-01']),  // payout for Nov, not Dec
  line('05/01/2027', '000114', 'DUITNOW TRSF DR', '300.00', '', [pad('TEST OWNER TWO', 25) + 'RENTAL REFUND']),                         // by owner name
  line('05/01/2027', '000115', 'DUITNOW TRSF DR', '85.20', '', [pad('BADAN PENGURUSAN BERSAMA', 25) + 'WATER BILL (OUTSTAND', 'TEST ZONE TZ 09-01']),
  line('05/01/2027', '000116', 'GIRO PYMT-ATM/EFT', '134.95', '', ['TENAGA NASIONAL BERHAD (T']),
  line('06/01/2027', '000117', 'DUITNOW TRSF CR', '', '500.00', [pad('SAME PAYER', 25) + 'Fund Transfer']),
  line('06/01/2027', '000117', 'DUITNOW TRSF CR', '', '500.00', [pad('SAME PAYER', 25) + 'Fund Transfer']),   // identical line, same day
  line('06/01/2027', '000118', 'DUITNOW TRSF CR', '', '700.00', [pad('LINA TAN', 25) + 'Fund Transfer']),     // one-word tenant name "Lina"
].join('\r\n') + '\r\n';

console.log('Reading the Public Bank file');
const p = parseBankFile(file);
const by = ref => p.rows.find(r => r.reference.startsWith(ref));
ok(p.bank === 'Public Bank' && p.headerLine === 17 && p.rows.length === 19 && p.problems.length === 0, `recognised as Public Bank: ${p.rows.length} lines, header on line ${p.headerLine + 1}`);
ok(by('000101').txn_date === '2027-01-02' && by('000101').amount === '1200.00' && by('000101').direction === 'IN', 'date DD/MM/YYYY, credit = money in');
ok(by('000101').payer === 'ZARA BINTI ABDUL RAHMANIA' && by('000101').description === 'DUITNOW TRSF CR · ZARA BINTI ABDUL RAHMANIA · Fund transfer · sewa Jan 2027',
   `name and note split apart: "${by('000101').description}"`);
ok(by('000102').payer === 'OMAR A/L KUMARESAN' && !/X{4}|1234/.test(by('000102').description), 'ATM/EFT: masked account number dropped, name kept');
ok(by('000106').payer === 'ACME LETTINGS SDN. BHD.' && by('000106').reference.includes('IMEPS') && !/HSB/.test(by('000106').description), 'DEP-ECP: payer from Reference 2, system id to reference, bank code dropped');
ok(!/NO DEFINE/i.test(by('000107').description), '"NO DEFINE" filler dropped');
ok(p.rows.filter(r => r.reference.startsWith('000117')).map(r => r.reference).join() === '000117,000117 #2', 'two identical lines on one day are both kept (numbered)');

console.log('Matching');
const db = new PGlite();
for (const f of ['supabase/migrations/0001_core.sql', 'supabase/migrations/0002_reference_data.sql', 'supabase/migrations/0003_stage1_workflow.sql']) await db.exec(read(f));
await db.exec(`
  insert into project(name) values ('Test Zone');
  insert into owner(display_name, legal_name) values ('TEST OWNER (TEST ZONE)','Test Owner'),('TEST OWNER TWO (TEST ZONE)','Test Owner Two');
  insert into unit(code, owner_id, is_room_rental) values ('TZ09-01 Test Zone',1,true),('TZ09-02 Test Zone',1,false),('TZ09-03 Test Zone',1,false),('TZ09-04 Test Zone',2,false);
  insert into room(unit_id,label) values (1,'Room 1'),(1,'Room 2'),(2,'Whole'),(3,'Whole'),(4,'Whole');
  insert into tenant(full_name) values ('Zara binti Abdul Rahmaniah Yusof'),('Omar Kumaresan'),('Payer One'),('Payer Two'),('Acme Lettings Sdn Bhd'),('Lina');
  insert into tenancy(id,room_id,tenant_id,start_date,end_date,agreed_rent) values
   ('T-ZARA',3,1,'2026-06-01','2027-05-31',1200),('T-OMAR',5,2,'2026-06-01','2027-05-31',800),
   ('T-R1',1,3,'2026-06-01','2027-05-31',600),('T-R2',2,4,'2026-06-01','2027-05-31',650),
   ('T-ACME-3',4,5,'2026-06-01','2027-05-31',2000),('T-LINA',2,6,'2026-01-01','2026-03-31',700);
  -- Acme also rents TZ09-02 from February: two tenancies on one payer
  insert into tenancy(id,room_id,tenant_id,start_date,end_date,agreed_rent) values ('T-ACME-2',3,5,'2026-12-01','2027-11-30',2000);
`);
await db.query(`select * from import_bank_lines('pbe.csv','test',$1)`, [JSON.stringify(p.rows)]);
const again = (await db.query(`select * from import_bank_lines('pbe.csv','test',$1)`, [JSON.stringify(p.rows)])).rows[0];
ok(again.added === 0 && again.skipped === 19, 'importing the same Public Bank file again adds nothing');
const m = Object.fromEntries((await db.query(`select reference, status, category_code cat, tenancy_id, (select code from unit where id=unit_id) unit, for_period, attention_reason why, payer_name from bank_line`)).rows.map(r => [r.reference.split(' ')[0] + (r.reference.includes('#2') ? '#2' : ''), r]));
ok(m['000101'].tenancy_id === 'T-ZARA' && m['000101'].status === 'Waiting for tick', 'name cut at 25 characters still finds the tenant');
ok(m['000102'].tenancy_id === 'T-OMAR', '"OMAR A/L KUMARESAN" matches tenant "Omar Kumaresan" (all words present)');
ok(m['000103'].tenancy_id === 'T-R2' && m['000103'].unit === 'TZ09-01 Test Zone', 'no known name, but "TZ0901 R2" in the note finds unit TZ09-01, Room 2');
ok(m['000104'].tenancy_id === 'T-ACME-2' && m['000105'].tenancy_id === 'T-ACME-3', 'one payer renting two units: the unit code in the note picks the tenancy');
ok(m['000106'].status === 'Needs attention' && /more than one/.test(m['000106'].why), 'same payer, no unit in the note: asks which tenancy');
ok(m['000107'].cat === 'statutory' && m['000108'].cat === 'tax' && m['000109'].cat === 'salary' && m['000112'].cat === 'bank_charge',
   'EPF, LHDN, salary, bank charge: company side, waiting for tick');
ok(m['000110'].cat === 'loan_instalment' && m['000111'].cat === 'internal_transfer', 'hire purchase beats "own account transfer"; other Hip Hip transfers are internal');
ok(m['000113'].cat === 'owner_payout' && m['000113'].unit === 'TZ09-01 Test Zone' && new Date(m['000113'].for_period).toISOString().startsWith('2026-11'),
   'rental refund: unit from the note, payout month Nov 2026 read from the note');
ok(m['000114'].cat === 'owner_payout' && m['000114'].unit === 'TZ09-04 Test Zone', 'rental refund with no unit: found by the owner name (owner has one unit)');
ok(m['000115'].cat === 'bill_paid_for_owner' && m['000115'].unit === 'TZ09-01 Test Zone', 'water bill via JMB: unit from the note');
ok(m['000116'].cat === 'bill_paid_for_owner' && m['000116'].status === 'Needs attention', 'TNB bill with no account number: asks for the unit');
ok(m['000117'].status === 'Needs attention' && m['000117#2']?.status === 'Needs attention', 'unknown payer: needs attention (both identical lines kept)');
ok(m['000118'].status === 'Needs attention' && !m['000118'].tenancy_id, 'one-word tenant name on an ended tenancy: not suggested');
ok(m['000101'].payer_name === 'ZARA BINTI ABDUL RAHMANIA', 'payer name stored on the bank line');

console.log('Data-check answers used in matching');
const rematch = async ref => { await db.query(`update bank_line set status = 'Needs attention', tenancy_id = null, unit_id = null, category_code = null, match_note = null where reference like $1`, [ref + '%']);
  await db.query(`select auto_match(id) from bank_line where reference like $1`, [ref + '%']);
  return (await db.query(`select status, category_code cat, tenancy_id, (select code from unit where id=unit_id) unit, attention_reason why from bank_line where reference like $1 order by id limit 1`, [ref + '%'])).rows[0]; };
await db.exec(`
  insert into payer_alias(payer, category_code, unit_id, room_label, source) values ('SAME PAYER','rent_received',1,'Room 1','test');
  insert into payer_alias(payer, category_code, source) values ('TEST STAFF ONE','rent_received','test');
  insert into payer_alias(payer, category_code, unit_text, source) values ('LINA TAN','rent_received','New House 1 (not set up)','test');`);
let r = await rematch('000117');
ok(r.status === 'Waiting for tick' && r.tenancy_id === 'T-R1', 'a payer staff confirmed is matched to that unit + room and its running tenancy');
r = await rematch('000109');
ok(r.cat === 'salary', 'a confirmed rent payer paid OUT (e.g. salary to the same person) is not treated as rent');
r = await rematch('000118');
ok(r.status === 'Needs attention' && /New House 1/.test(r.why), 'confirmed payer for a unit not set up yet: shows the answer and asks to add the unit');
await db.exec(`update unit set managed = false, excluded_reason = 'Director unit' where code = 'TZ09-02 Test Zone'`);
r = await rematch('000104');
ok(r.status === 'Needs attention' && /not under Hip Hip TMS \(Director unit\)/.test(r.why), 'money for an excluded (director) unit is held for a person');
await db.exec(`update unit set managed = true where code = 'TZ09-02 Test Zone'; update tenancy set end_date = '2026-06-30' where id = 'T-ZARA'`);
r = await rematch('000101');
ok(r.tenancy_id !== 'T-ZARA', 'tenancy ended months ago: not suggested');
await db.exec(`update tenancy set holdover_since = '2026-07-01' where id = 'T-ZARA'`);
r = await rematch('000101');
ok(r.tenancy_id === 'T-ZARA' && r.status === 'Waiting for tick', 'same tenancy marked as holdover (still paying after the end date): matched again');
await db.exec(`update unit set tnb_account = null; insert into ignored_utility_account values ('219999999999','Staff hostel','Not under Hip Hip TMS');
  update bank_line set description = description || ' · 219999999999' where reference like '000116%'`);
r = await rematch('000116');
ok(r.status === 'Needs attention' && !r.cat && /Staff hostel/.test(r.why), 'TNB bill for an account on the ignore list: not charged to any owner');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
