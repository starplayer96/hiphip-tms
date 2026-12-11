// Checks 0004_supabase_access.sql: row level security and roles, with a stand-in for Supabase's auth.jwt().
// Run: node tests/test_access.mjs   (from the project folder)
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const db = new PGlite();
const read = p => readFileSync(root + p, 'utf8');
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };
const err = async sql => { try { await db.query(sql); return null; } catch (e) { return e.message; } };

// Stand-in for what Supabase already has
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
  grant usage on schema auth to authenticated, anon;
`);
for (const f of ['supabase/migrations/0001_core.sql', 'supabase/migrations/0002_reference_data.sql',
                 'supabase/migrations/0003_stage1_workflow.sql', 'supabase/seed/master_log_seed.sql']) await db.exec(read(f));
await db.exec(`grant usage on schema public to authenticated, anon;
  grant all on all tables in schema public to authenticated, anon;
  grant all on all sequences in schema public to authenticated, anon;
  grant execute on all functions in schema public to authenticated, anon;`);
await db.exec(read('supabase/migrations/0004_supabase_access.sql'));
await db.exec(read('supabase/migrations/0007_cs_view.sql'));
await db.exec(`insert into app_user(email, full_name, role) values ('kelly@test','Kelly','admin'),('acc@test','Accounts','accounts'),('cs@test','CS','cs');
  insert into owner_private(owner_id, bank_account) values (1,'1234567890');
  insert into tenant_private(tenant_id, phone) values (1,'0123456789') on conflict (tenant_id) do update set phone = excluded.phone;`);

const as = async email => db.exec(`reset role; set role authenticated; select set_config('request.jwt.claims', '${JSON.stringify({ email, role: 'authenticated' })}', false);`);
const count = async t => Number((await db.query(`select count(*) n from ${t}`)).rows[0].n);

console.log('Reading');
await as('stranger@test');
ok(await count('unit') === 0, 'someone not on the staff list sees no units');
await as('acc@test');
ok(await count('unit') === 82, 'accounts staff see all 82 units');
ok(await count('owner_private') === 0, 'accounts staff cannot see owner bank details');
ok(await count('audit_log') === 0, 'accounts staff cannot read the audit log');
await as('kelly@test');
ok(await count('owner_private') === 1, 'admin can see owner bank details');
await db.exec(`reset role; set role anon; select set_config('request.jwt.claims', '', false);`);
ok(!!(await err(`select count(*) from unit`)), 'signed out: refused');

console.log('Doing');
await as('cs@test');
ok((await err(`select * from import_bank_lines('x.csv','cs','[]')`))?.includes('cannot do this'), 'CS cannot import bank files');
ok(!!(await err(`update unit set notes='x' where id=1`)) || (await db.query(`update unit set notes='x' where id=1`)).affectedRows === 0, 'CS cannot change a unit');
await as('acc@test');
const imp = await db.query(`select * from import_bank_lines('jan.csv','acc','[{"txn_date":"2027-01-03","description":"JOMPAY TNB 000","direction":"OUT","amount":"10.00"}]')`);
ok(imp.rows[0].added === 1, 'accounts can import a bank file (and the audit log still records it)');
ok((await err(`select approve_statement(1,'2027-01-01','acc')`))?.includes('cannot do this'), 'accounts cannot approve a statement');
ok((await err(`select close_month('2027-01-01','acc')`))?.includes('cannot do this'), 'accounts cannot close the month');
ok(!!(await err(`delete from bank_line`)) || (await db.query(`delete from bank_line`)).affectedRows === 0, 'nobody can delete bank lines');
await as('kelly@test');
ok((await err(`select close_month('2027-01-01','kelly')`))?.includes('Cannot close'), 'admin reaches the month-end checks');
await db.exec('reset role');
ok(Number((await db.query(`select count(*) n from audit_log where table_name='bank_line'`)).rows[0].n) >= 1, 'audit log written for the accounts user');

console.log('Customer Service (0007)');
await as('cs@test');
ok(await count('tenant_private') >= 1, 'CS can see tenant phone numbers (to chase rent)');
ok(await count('owner_private') === 0, 'CS cannot see owner bank details');
ok((await db.query(`update tenancy set notes='called' where id=(select min(id) from tenancy)`)).affectedRows === 1, 'CS can edit a tenancy');
ok((await db.query(`insert into contact_log(tenancy_id, kind, note, logged_by) values ((select min(id) from tenancy),'reminder','sent','cs@test')`)).affectedRows === 1, 'CS can log a reminder');
ok(!!(await err(`insert into rent_due(tenancy_id, period, due_date, amount) values ((select min(id) from tenancy),'2031-01-01','2031-01-01',1)`)), 'CS cannot write rent due directly');
await as('acc@test');
ok(await count('tenant_private') === 0, 'accounts still cannot see tenant contacts');
ok(!!(await err(`update tenancy set notes='x' where id=(select min(id) from tenancy)`)) || (await db.query(`update tenancy set notes='x' where id=(select min(id) from tenancy)`)).affectedRows === 0, 'accounts cannot edit tenancies');
await db.exec('reset role');
ok(Number((await db.query(`select count(*) n from audit_log where table_name='contact_log'`)).rows[0].n) === 1, 'audit log records the contact log entry');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
