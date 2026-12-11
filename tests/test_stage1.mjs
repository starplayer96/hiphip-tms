// Stage 1 workflow checks: bank import -> matching -> tick -> receipts -> TMS -> statements -> month-end -> payout.
// Run: node tests/test_stage1.mjs   (from the project folder)
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { parseBankFile } from '../web/lib/bank-file.mjs';

const root = new URL('..', import.meta.url).pathname;
const db = new PGlite();
const read = p => readFileSync(root + p, 'utf8');
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const err = async (sql, p) => { try { await db.query(sql, p); return null; } catch (e) { return e.message; } };

for (const f of ['supabase/migrations/0001_core.sql', 'supabase/migrations/0002_reference_data.sql',
                 'supabase/migrations/0003_stage1_workflow.sql', 'supabase/migrations/0006_clearer_month_end_wording.sql', 'supabase/seed/master_log_seed.sql']) await db.exec(read(f));

// Test unit with five rooms and named test tenants (not real people), kept apart from the Master Log units
await db.exec(`insert into owner(display_name, legal_name) values ('TEST OWNER (TEST)','Test Owner');
  insert into unit(code, owner_id, is_room_rental, tnb_account) values ('TEST-01 Test Tower',(select max(id) from owner), true, '299990000001');`);
const U = (await one(`select id from unit where code='TEST-01 Test Tower'`)).id;
await db.exec(`
  insert into room(unit_id,label) values (${U},'Room 1'),(${U},'Room 2'),(${U},'Room 3'),(${U},'Room 4'),(${U},'Room 5') on conflict do nothing;
  insert into tenant(full_name) values ('Testa Alpha'),('Testa Bravo'),('Testa Charlie'),('Testa Delta'),('Testa Echo');
  insert into tenant_private(tenant_id, ic_passport, phone) select id, '900101-01-9999', '012-9999999' from tenant where full_name='Testa Alpha';
  insert into tenancy(id,room_id,tenant_id,start_date,end_date,agreed_rent,rent_due_day,security_deposit,utility_deposit)
  select 'T-'||r.label, r.id, (select id from tenant where full_name = 'Testa '||(array['Alpha','Bravo','Charlie','Delta','Echo'])[substr(r.label,6)::int]),
         '2027-01-01','2027-12-31',(array[800,750,615,700,755])[substr(r.label,6)::int], 5, 1600, 300
  from room r where r.unit_id=${U} and r.label like 'Room %';
  insert into tms_rule(unit_id,effective_from,rate,cap,reason,set_by) values (${U},'2027-01-01',0.10,300,'Agreement: 10%, max RM300','test');
  insert into opening_balance(unit_id,as_of,amount,confirmed_by,confirmed_at) values (${U},'2027-01-01',-1910,'test',now());
  insert into agent(name, bank_text_match) values ('Test Realty','TESTREALTY');
`);
await db.query(`select generate_rent_roll('2027-01-01')`);

console.log('Bank file reading');
const csv = `Public Bank client account statement
Date,Transaction,Cheque/Ref No,Debit,Credit,Balance
01/01/2027,Balance B/F,,,,"10,000.00"
02/01/2027,IBG CREDIT,R1,,800.00,"10,800.00"
,TESTA ALPHA RENT JAN,,,,
03/01/2027,DUITNOW TRANSFER,R2,,615.00,"11,400.00"
04/01/2027,JOMPAY TNB 299990000001,P1,238.40,,"11,161.60"
05/01/2027,IBG HOORAY MANAGEMENT REFERRAL,P2,150.00,,"11,011.60"
06/01/2027,IBG CREDIT TESTREALTY SDN BHD,R3,675.00,,
06/01/2027,IBG CREDIT TESTA ECHO DEPOSIT,R4,,1900.00,"12,236.60"
07/01/2027,CASH DEPOSIT,R5,,999.00,"13,235.60"
07/01/2027,IBG CREDIT TESTA BRAVO,R6,,900.00,"14,135.60"`.replace('R3,675.00,,', 'R3,,675.00,"11,686.60"');
const parsed = parseBankFile(csv);
ok(parsed.rows.length === 8 && parsed.rows[0].txn_date === '2027-01-02' && parsed.rows[2].direction === 'OUT' && parsed.rows[0].running_balance === '10800.00',
   `CSV read: ${parsed.rows.length} lines, header found on line ${parsed.headerLine + 1}, DD/MM/YYYY dates and "10,800.00" amounts handled`);
ok(parsed.rows[0].description === 'IBG CREDIT TESTA ALPHA RENT JAN', `description wrapped onto the next row is joined: "${parsed.rows[0].description}"`);
ok(parsed.problems.length === 1 && /Balance B\/F|no amount/.test(parsed.problems[0].reason + parsed.problems[0].text), 'the "Balance B/F" row is skipped, not imported');

console.log('Import and matching');
let r = await one(`select * from import_bank_lines('jan.csv','test',$1)`, [JSON.stringify(parsed.rows)]);
ok(r.added === 8 && r.skipped === 0, `first import: ${r.added} added`);
r = await one(`select * from import_bank_lines('jan-again.csv','test',$1)`, [JSON.stringify(parsed.rows)]);
ok(r.added === 0 && r.skipped === 8, 'same file again: all 8 skipped, nothing doubled (C2)');
const q = Object.fromEntries((await db.query(`select reference, status, category_code, tenancy_id, unit_id, attention_reason from bank_line`)).rows.map(x => [x.reference, x]));
ok(q.R1.status === 'Waiting for tick' && q.R1.tenancy_id === 'T-Room 1' && q.R1.category_code === 'rent_received', 'tenant name in description -> rent for T-Room 1, waiting for tick');
ok(q.R2.status === 'Waiting for tick' && q.R2.tenancy_id === 'T-Room 3', 'no name, but only one tenant owes exactly RM615 -> T-Room 3 suggested');
ok(q.P1.status === 'Waiting for tick' && q.P1.unit_id === U && q.P1.category_code === 'bill_paid_for_owner', 'TNB bill found its unit by account number');
ok(q.P2.status === 'Waiting for tick' && q.P2.category_code === 'referral_fee', 'Hooray referral fee -> company side');
ok(q.R3.status === 'Needs attention' && q.R3.category_code === 'agent_remittance', 'agent remittance -> needs a split');
ok(q.R4.status === 'Waiting for tick' && q.R4.category_code === 'deposit_received', 'RM1,900 from Testa Echo = 1,600 + 300 deposits -> deposit received');
ok(q.R5.status === 'Needs attention' && /find the slip/.test(q.R5.attention_reason), `cash with no name -> needs attention: "${q.R5.attention_reason}"`);
ok(q.R6.status === 'Waiting for tick', 'Testa Bravo RM900 -> rent, waiting for tick');
const id = ref => db.query(`select id from bank_line where reference=$1`, [ref]).then(x => x.rows[0].id);

console.log('Tick and post');
const or1 = (await one(`select tick_bank_line($1,'test') d`, [await id('R1')])).d;
ok(or1 === 'OR/27/01/001', `rent ticked -> receipt ${or1}`);
ok((await err(`select tick_bank_line($1,'test')`, [await id('R1')]))?.includes('Already posted'), 'ticking twice is refused');
await db.query(`select tick_bank_line($1,'test')`, [await id('R2')]);
const tnb = (await one(`select tick_bank_line($1,'test') d`, [await id('P1')])).d;
ok(/^DNRE-2701-001$/.test(tnb), `TNB bill ticked -> owner charge ${tnb}`);
await db.query(`select tick_bank_line($1,'test')`, [await id('P2')]);
await db.query(`select tick_bank_line($1,'test')`, [await id('R4')]);
const dep = await one(`select security_held, utility_held from v_deposits_held where tenancy_id='T-Room 5'`);
ok(Number(dep.security_held) === 1600 && Number(dep.utility_held) === 300, `deposit held for T-Room 5: security RM${dep.security_held} + utility RM${dep.utility_held} (R5: held, not owner income)`);
const over = await err(`select tick_bank_line($1,'test')`, [await id('R6')]);
ok(over?.includes('RM150.00 more than the rent owed'), 'RM900 against RM750 rent is refused: split it instead');
ok((await one(`select status from bank_line where reference='R6'`)).status === 'Waiting for tick', '... and nothing was posted for it');
let e = await err(`select tick_bank_line($1,'test')`, [await id('R3')]);
ok(e?.includes('receipt screen'), 'agent remittance cannot be ticked without a split: ' + e);

console.log('Receipt split');
e = await err(`select post_split_receipt($1,'T-Room 2',$2,75,'test')`, [await id('R3'), JSON.stringify([{ fee_code: 'rent', amount: 700 }])]);
ok(e?.includes('Left to split: RM50'), 'a split that does not add up is refused, with what is left to split');
const rd2 = (await one(`select id from rent_due where tenancy_id='T-Room 2' and period='2027-01-01'`)).id;
const or3 = (await one(`select post_split_receipt($1,'T-Room 2',$2,75,'test') d`, [await id('R3'), JSON.stringify([{ fee_code: 'rent', amount: 750, rent_due_id: rd2 }])])).d;
ok(!!or3, `agent remittance RM675 + agent fee RM75 = RM750 rent -> ${or3}, agent fee posted OUT (R7)`);
const rd2b = rd2; // Bravo's RM900: Jan rent RM750 + RM150 advance for Feb
await db.query(`select generate_rent_roll('2027-02-01')`);
const febB = (await one(`select id from rent_due where tenancy_id='T-Room 2' and period='2027-02-01'`)).id;
e = await err(`select post_split_receipt($1,'T-Room 2',$2,0,'test')`, [await id('R6'), JSON.stringify([{ fee_code: 'rent', amount: 900, rent_due_id: rd2b }])]);
ok(e?.includes('more than is owed'), 'putting RM900 on a month already paid is refused');
// Room 2's January rent is already fully paid by the agent; so Bravo's RM900 is Feb rent + RM150 credit note
await db.query(`select post_split_receipt($1,'T-Room 2',$2,0,'test')`, [await id('R6'), JSON.stringify([{ fee_code: 'rent', amount: 750, rent_due_id: febB, note: 'Feb 27 in advance' }, { fee_code: 'rent', amount: 150, note: 'Credit held for Mar 27' }])]);
await db.query(`select set_bank_line($1,'rent_received',null,'T-Room 4',null,'Cash slip seen')`, [await id('R5')]);
ok((await err(`select tick_bank_line($1,'test')`, [await id('R5')]))?.includes('more than the rent owed'), 'RM999 cash for a RM700 tenancy is refused');
await db.query(`select post_split_receipt($1,'T-Room 4',$2,0,'test')`, [await id('R5'), JSON.stringify([{ fee_code: 'rent', amount: 700, rent_due_id: (await one(`select id from rent_due where tenancy_id='T-Room 4' and period='2027-01-01'`)).id }, { fee_code: 'stamping_fee', amount: 299 }])]);

console.log('Month-end');
let checks = Object.fromEntries((await db.query(`select * from month_end_checks('2027-01-01')`)).rows.map(x => [x.check_name, x.items]));
ok(checks['Units with rent due but no TMS charge'] >= 1, 'before TMS: the check lists units with no TMS charge');
ok(checks['Receipts with fees waiting for Kelly'] === 1, 'stamping fee waits on Kelly and blocks the close');
ok((await err(`select close_month('2027-01-01','test')`))?.includes('Cannot close Jan 2027'), 'closing with open checks is refused');
const nTms = (await one(`select post_tms_for_month('2027-01-01','test') n`)).n;
const nTms2 = (await one(`select post_tms_for_month('2027-01-01','test') n`)).n;
const tmsLine = await one(`select amount, description, doc_no from owner_charge where unit_id=${U} and kind='tms' and period='2027-01-01'`);
ok(nTms >= 1 && nTms2 === 0, `TMS posted for ${nTms} units; running again adds none`);
ok(Number(tmsLine.amount) === 300 && tmsLine.doc_no.startsWith('TMS-2701/'), `TEST-01 TMS on agreed rent RM3,620, 10% capped -> RM${tmsLine.amount} "${tmsLine.description}"`);
// Kelly decides stamping fee is company income (for the test only)
await db.exec(`update fee_type set income_to='company_income' where code='stamping_fee'`);
await db.query(`select build_statements('2027-01-01')`);
const st = await one(`select * from statement where unit_id=${U} and period='2027-01-01'`);
const um = await one(`select * from unit_month(${U},'2027-01-01')`);
console.log(`  info TEST-01 Jan: opening ${st.opening}, in ${st.total_in}, out ${st.total_out}, payout ${st.payout}, closing ${st.closing}`);
ok(Number(st.total_in) === 800 + 615 + 750 + 900 + 700, `money in = rents received RM${st.total_in} (deposits and the stamping fee are not owner income)`);
ok(Number(st.total_out) === 238.40 + 75 + 300, `money out = TNB + agent fee + TMS = RM${st.total_out}`);
ok(Number(st.payout) === Number(um.payout) && Number(st.payout) === Math.max(-1910 + 3765 - 613.40, 0), `payout = what is above zero after deducting everything: RM${st.payout} (R4)`);
const lines = (await db.query(`select * from statement_lines(${U},'2027-01-01')`)).rows;
const text = JSON.stringify(lines);
ok(!text.includes('900101') && !text.includes('012-999') && !/Testa/.test(text), 'statement lines show rooms, not tenant names, IC or phone (C6)');
ok(!/deposit/i.test(text), 'deposits are not on the owner statement (R5)');
ok(lines.length === 9, `statement has ${lines.length} lines`);
await db.exec(`insert into owner_charge(unit_id,period,kind,description,amount,created_by) values (${U},'2027-01-01','repair','Late repair bill',50,'test')`);
ok((await err(`select approve_statement(${U},'2027-01-01','Kelly')`))?.includes('Rebuild'), 'figures changed after building: approval refused until rebuilt');
await db.query(`select build_statements('2027-01-01')`);
for (const s of (await db.query(`select unit_id from statement where period='2027-01-01'`)).rows) await db.query(`select approve_statement($1,'2027-01-01','Kelly')`, [s.unit_id]);
checks = (await db.query(`select * from month_end_checks('2027-01-01') where blocking and items > 0`)).rows;
ok(checks.length === 0, 'all blocking checks clear: ' + (checks.map(c => c.check_name).join(', ') || 'none'));
await db.query(`select close_month('2027-01-01','Kelly')`);
ok((await err(`insert into owner_charge(unit_id,period,kind,description,amount,created_by) values (${U},'2027-01-01','repair','x',1,'t')`))?.includes('locked'), 'January is locked after close (C4)');
ok((await err(`update statement set payout = 1 where unit_id=${U} and period='2027-01-01'`))?.includes('locked'), 'an approved statement cannot be changed after close');

console.log('Payout in February');
const pay = Number((await one(`select payout from statement where unit_id=${U} and period='2027-01-01'`)).payout);
const febFile = [
  { txn_date: '2027-02-03', description: 'IBG TO OWNER B29-12', reference: 'PO1', direction: 'OUT', amount: (pay + 10).toFixed(2), running_balance: '1.00' },
  { txn_date: '2027-02-03', description: 'IBG TO OWNER B29-12', reference: 'PO2', direction: 'OUT', amount: pay.toFixed(2), running_balance: '2.00' },
];
await db.query(`select * from import_bank_lines('feb.csv','test',$1)`, [JSON.stringify(febFile)]);
await db.query(`select set_bank_line($1,'owner_payout',${U},null,'2027-01-01',null)`, [await id('PO1')]);
ok((await err(`select tick_bank_line($1,'test')`, [await id('PO1')]))?.includes('approved statement says'), 'payout of the wrong amount is refused');
await db.query(`select set_bank_line($1,'owner_payout',${U},null,'2027-01-01',null)`, [await id('PO2')]);
const pv = (await one(`select tick_bank_line($1,'test') d`, [await id('PO2')])).d;
ok(pv?.startsWith('PV/27/02/'), `the approved payout goes through after the January lock: ${pv}`);
await db.query(`select set_bank_line($1,'owner_payout',${U},null,'2027-01-01',null)`, [await id('PO1')]);
await db.query(`update bank_line set amount=$2 where id=$1`, [await id('PO1'), pay]);
ok(!!(await err(`select tick_bank_line($1,'test')`, [await id('PO1')])), 'January cannot be paid out a second time (R9)');
const feb = await one(`select * from unit_month(${U},'2027-02-01')`);
ok(Number(feb.opening) === Number(st.closing) || Number(feb.opening) === Number((await one(`select closing from statement where unit_id=${U} and period='2027-01-01'`)).closing), `February opens with January's closing balance: RM${feb.opening}`);

if (process.env.SAMPLE_OUT) {   // writes the test unit's January statement for a sample PDF
  const s1 = await one(`select * from statement where unit_id=${U} and period='2027-01-01'`);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(process.env.SAMPLE_OUT, JSON.stringify({ unitCode: 'TEST-01 Test Tower', ownerName: 'TEST OWNER (TEST)', period: '2027-01-01', approved: true,
    opening: +s1.opening, totalIn: +s1.total_in, totalOut: +s1.total_out, payout: +s1.payout, closing: +s1.closing,
    lines: (await db.query(`select * from statement_lines(${U},'2027-01-01')`)).rows.map(l => ({ line_date: new Date(l.line_date).toISOString().slice(0, 10), doc_no: l.doc_no, description: l.description,
      money_in: l.money_in === null ? null : +l.money_in, money_out: l.money_out === null ? null : +l.money_out })) }));
}
console.log('SQL Account invoice export');
const ex1 = (await db.query(`select * from sql_invoice_export('2027-01-01')`)).rows;
const tmsRow = ex1.find(r => r.item_code === 'TMS01' && r.company_name.includes('TEST-01'));
ok(tmsRow && tmsRow.doc_no.startsWith('TMS-2701/') && tmsRow.doc_date === '01/01/2027' && tmsRow.terms === '30 Days'
   && tmsRow.description === 'TENANT MANAGEMENT SERVICE FEE - JAN 2027' && tmsRow.company_name === 'TEST OWNER (TEST-01 TEST TOWER)' && Number(tmsRow.amount) === 300,
   `TMS invoice row in the A28-14 draft layout: ${tmsRow?.doc_no} ${tmsRow?.doc_date} ${tmsRow?.company_name}`);
ok(/no SQL Account 300- code/.test(tmsRow.problem), 'a unit without a 300- code is exported with a problem note, not silently');
await db.exec(`update unit set sql_code = '300-T9999' where id = ${U}; update sql_item set confirmed = true where kind = 'tms'`);
const ex2 = (await db.query(`select * from sql_invoice_export('2027-01-01')`)).rows;
ok(ex2.find(r => r.item_code === 'TMS01' && r.company_name.includes('TEST-01')).code === '300-T9999' && !ex2.find(r => r.item_code === 'TMS01' && r.company_name.includes('TEST-01')).problem, 'with the code and a confirmed item, the TMS row is clean');
ok(ex2.filter(r => r.problem && /item\/GL not confirmed/.test(r.problem)).length === ex2.filter(r => r.item_code !== 'TMS01').length, 'reimbursement / repair rows flag that their item and GL are still to confirm');

console.log('SQL Account payment import (v6.9 layout)');
const payx = (await db.query(`select * from sql_payment_export('2027-01-01','2027-02-28')`)).rows;
const byLine = async ref => { const bid = Number(await id(ref)); return payx.find(r => Number(r.bank_line_id) === bid); };
const pR1 = await byLine('R1'), pP1 = await byLine('P1'), pPO2 = await byLine('PO2');
ok(pR1?.sheet === 'customer_payment' && pR1.doc_no === 'OR/27/01/001' && pR1.code === '300-T9999' && /^Payment Received From Tenant \(.+\) - Rental TEST-01 Test Tower \[bank ref /.test(pR1.description) && !pR1.problem,
   `rent -> Customer Payment (OR) on the owner's 300- code: ${pR1?.description}`);
ok(pP1?.sheet === 'cash_book_pv' && /^PV\/27\/01\/\d{3}$/.test(pP1.doc_no) && pP1.gl === '306-000' && !pP1.problem,
   `TNB bill paid for an owner -> Cash Book PV to 306-000 with its own PV number ${pP1?.doc_no}`);
ok(pPO2?.sheet === 'customer_refund' && pPO2.doc_no.startsWith('PV/27/02/') && /^Rental Refund - Jan 27/.test(pPO2.description),
   `payout -> Customer Refund (PV) "${pPO2?.description}"`);
ok(new Set(payx.map(r => r.doc_no)).size === payx.length, 'every exported payment has its own document number');

const hoU = (await one(`select tenancy_id from rent_due limit 1`)).tenancy_id;
await db.exec(`insert into tenancy(id, room_id, tenant_id, start_date, end_date, agreed_rent, holdover_since)
  select 'T-HOLD', room_id, tenant_id, '2026-01-01', '2026-12-31', 900, '2027-01-01' from tenancy where id = '${hoU}'`);
await db.query(`select generate_rent_roll('2027-03-01')`);
ok((await one(`select count(*)::int n from rent_due where tenancy_id = 'T-HOLD' and period >= '2027-01-01'`)).n === 3, 'holdover tenancy (agreement ended Dec 2026, still paying) keeps getting rent due Jan-Mar 2027');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
