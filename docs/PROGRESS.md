# Hip Hip TMS – progress log

Plan: Stage 1 core ready for January 2027 month-end (end Jan) · Stage 2 operations (Feb) · Stage 3 WhatsApp (Mar) · Stage 4 SQL Account API + slip reading (Apr).
January 2027 runs on the existing Google Sheet in parallel.

## 11 Dec 2026 (late night) – Database live on Supabase
- Supabase project **hiphip-tms** created in Singapore (Free plan for now; upgrade to Pro before go-live on 1 Jan 2027).
- Migrations 0001 to 0005 applied. 0005 is new: it stops signed-out visitors calling the staff-role and audit functions (from the Supabase security check).
- Starting data loaded and counted: 26 projects, 58 owners, 82 units, 59 rooms, 59 tenants, 60 tenancies, 212 Master Log history lines, 82 TMS rates, 70 owner SQL codes, 18 rent codes, 41 confirmed bank payers, 25 ignored TNB accounts, JMB supplier codes for 8 buildings.
- Vercel project created by the user from the GitHub repo (root `web/`). Next: add the two Supabase settings in Vercel, Singapore region, redeploy, then set the sign-in address in Supabase, add the staff list and invite staff.
- Remaining Supabase security notes are low risk (functions without a fixed search path); to tidy later.

## 11 Dec 2026 (late night) – SQL Account receipts and payment vouchers
- Read Kelly's "May-Oct 2026 SQL Import (2025 method) v6.9" (now shared) and built the payment export to match it. Month-end step 6 downloads one CSV per SQL import screen, for the bank lines posted that month, in the v6.9 order and with its exact columns:
  1. Customer Payment (OR): rent, deposits and other money from tenants, on the **owner's** 300- code (tenants never get a code). Description "Payment Received From Tenant (name) - Rental <unit> [bank ref …]".
  2. Customer Refund (PV): rental refunds (payouts) and deposit refunds, on the owner's code ("Rental Refund - Nov 26 [bank ref …]").
  3. Supplier Payment: JMB / management offices and repair suppliers, with the 400- codes used in v6.9 (e.g. Merak Kayangan 400-B0006, Almas 400-B0003, Tanradio 400-T0003). Public Bank cuts the JMB name, so the unit's building picks the JMB code.
  4. Cash Book PV: TNB/IWK paid for owners 306-000, salary 410-001, SOCSO 909-000, tax 415-000, staff claims 937-000, bank charges 902-000, Hooray 930-000, each loan / hire purchase to its own GL (470-001/002/003, 460-020/030).
  5. Cash Book OR: company income.
  Payment method 310-000 (Public Bank 3206984010), cheque number TRANSFER, as in v6.9. Lines that can't be exported yet are left out and listed on the month-end page with the reason.
- Document numbers now follow SQL Account: OR/26/12/001 and PV/26/12/001 (were OR/26/12001 and PV-2612-001). Bills and company costs get their own PV/OR number when ticked.
- Found and fixed: holdover tenancies (still paying after the agreement end date) were not getting rent due, so their rent couldn't be ticked. They now get rent due until they move out.
- Local trial on the real December file (pretending go-live was 1 Dec): 45 lines ticked and exported cleanly; 7 left out because their GL isn't known (4 transfers between Hip Hip accounts, 2 EPF, 1 PERKESO wage subsidy).
- Automated checks: 121 of 121 passing.
- **For Kelly**: GL for EPF (KWSP), transfers between Hip Hip accounts, PERKESO wage subsidy; whether the DNRE reimbursement invoice should credit 306-000; whether deposit refunds should use PV numbers too (now RF-…); knock-off against invoices/receipts is left for SQL (lines import as unapplied).

## 11 Dec 2026 (night) – Data check answers loaded, matching re-run, SQL Account export
- Loaded what Kelly answered (`scripts/apply_data_check.py` → `supabase/seed/data_check_answers.sql`, report in `supabase/seed/data_check_report.md`):
  - TMS rates for all 37 units from go-live: 10% of agreed rent, no cap, except 2-30-C Sentral Suites 8% and D19-12 Season Larkin 15%.
  - Left out of TMS (no Hip Hip fee, money for them is held for a person): the 7 director units in Paradiso, C02-05 Larkin (Hip Hip's own unit), B21-07 and A15-07 The Pano (Hooray agreement).
  - SQL Account codes per unit: 88 loaded. Rule R8 now reads one unit = one 300- code.
  - TNB: 2 accounts confirmed to units, 25 accounts marked "not Hip Hip TMS" (their bills are never charged to an owner).
  - Units: 31 answers (whole unit / room rental, B08-13 Room 4 tenancy). Tenancies: 30 answers (holdovers still paying after the end date, start/end dates, deposits).
- Matching now uses the 41 payers confirmed on the bank-lines sheet first (by payer name, and the note where one payer pays for two things), counts holdover tenancies as running, and holds lines for excluded units or ignored TNB accounts for a person.
- Real December file again: **57 of 89 lines ready to tick (was 38)**: 29 of 49 money in (was 10), 28 of 40 money out. 32 still need a person: the 10 lines marked NEEDS KELLY, 9 rent payments for rooms that have no tenancy in the Master Log yet (B17-E7, B12-12, D08-05) or a director unit, 5 mixed payments to split, and 8 lines for units not in the Master Log (7 Flora 9, 23 Dahlia 4, 7 & 11 Gunung Panti, 30 Pulai 5, DUR C-11-05, 33 Orkid 5) or the Paradiso JMB level instalments.
- SQL Account export: month-end step 5 downloads a Sales > Invoice CSV in the column layout of the A28-14 draft (DocNo, DocDate, Code, CompanyName, Terms 30 Days, … _ItemCode TMS01, _Account). One invoice per TMS/DNRE/MCW/ACOM document, dated the 1st (TMS) or 10th (reimbursements). Rows without a 300- code or with an item/GL not yet confirmed are left out and listed on the page. With today's data, January 2027 gives 15 TMS invoices.
- Automated checks: 116 of 116 passing.
- **Waiting on Kelly**: the 10 NEEDS KELLY bank lines; 111 Master Log gaps (56 tenancies, 50 units, 5 TNB); owner-code conflicts (B32-12 Arete vs The Seed, B-01-06 vs B02-05 Estana, 16 Akasia 4 owner, two codes for 3 Gunung Pulai 5/6); units missing from the Master Log listed above; how to book payments for director units; SQL item and GL codes for TMS (500-001?) and for reimbursements/repairs/agent fees. (The v6.9 sample was shared later the same night: see above.)

## 11 Dec 2026 (evening) – Public Bank importer finished on the real export
- Read the real Public Bank CSV (1–11 Dec 2026, 89 lines). The importer now reads this layout: 17 lines of account details before the header, text wrapped as ="...", separate debit/credit columns, the other party's name and note run together in Reference 1 (name padded to 25 characters), and DEP-ECP/DR-ECP lines with the party in Reference 2. Masked account numbers are dropped. Two identical lines on one day are both kept. Importing the same file twice adds nothing.
- Matching learnt the Public Bank patterns:
  - Tenant names cut at 25 characters, and names written with "A/L" / "BINTI" (all words of the tenant's name present).
  - Unit codes in the note ("B1212 R4", "PARADISO B 29-12", "B17-E7 (Dec)"), with the room number when given.
  - One company paying for several units: the unit code in the note picks the tenancy.
  - Company costs, ready to tick: salary, staff claims, EPF, SOCSO, LHDN and tax agent, hire purchase, bank charges, transfers between Hip Hip accounts, referral fees.
  - "RENTAL REFUND" = payout to owner: unit from the note or the owner's name; the payout month is read from the note ("NOV 2026"; cut-off years like "OCT 20" are handled).
  - "Rental Deposit refund", TNB (Tenaga Nasional), water bills and JMB maintenance: unit from the note, otherwise Needs attention.
- Result on the real December file, using the EXAMPLE Master Log: 38 of 89 lines are ready to tick (28 of 40 money out, 10 of 49 money in); 51 need a person. Most money-in misses are tenants who are not in the EXAMPLE Master Log or whose tenancy has passed its end date, so this should improve once Kelly's data check and the real Master Log are in.
- Automated checks: 105 of 105 passing (new: 22 Public Bank checks, using made-up names; the real statement is not stored in the code).

## 11 Dec 2026 (afternoon) – Answers applied
- Confirmed: rent shows on the statement on the date it reached the bank, so owners are never paid in advance. This is how it was built (rule R11).
- The client account is with **Public Bank**, not Maybank. The importer, screens and setup steps now say Public Bank, and the importer joins descriptions that wrap onto a second row and skips "Balance B/F" rows. Column names still to be confirmed on one real Public Bank CSV export.
- Automated checks: 83 of 83 passing.

## 11 Dec 2026 (later) – Stage 1 workflow and staff screens built
**Done**
- Database workflow (`supabase/migrations/0003_stage1_workflow.sql`):
  - Bank import from the bank CSV (Public Bank). Lines already imported are skipped, so overlapping files are safe.
  - Matching suggests a category, unit and tenancy: tenant name in the description, the only unpaid rent of that exact amount, utility account number, payee keyword, agent name. Nothing posts by itself; staff tick.
  - Tick posts the line and makes the document number: rent → OR receipt clearing the oldest unpaid month; deposits → held (split into security + utility); TNB/IWK/water → DNRE charge; repair → MCW; payout → PV, only for the approved statement amount.
  - Receipt split for agent remittances, advance rent and mixed payments. The split must reach zero; the agent fee posts as money out (ACOM).
  - Month-end: rent roll, TMS for every unit (10% of agreed rent, or the unit's rate and cap), statements (deduct everything, pay out only above zero), Kelly approves, close. The close is refused while any check is open.
- Staff access (`0004_supabase_access.sql`): only staff on the list can sign in or see data; bank, IC and phone numbers are admin-only; only Kelly/Michelle approve statements and close months; nobody can delete money records.
- Staff app (`web/`, Next.js for Vercel): Today, Bank lines (import, queue, change, tick), Split a receipt, Receipts and arrears (with deposits held), Owner statements (approve, PDF), Month-end (steps and checks). Builds cleanly.
- Owner statement PDF: rooms only, no tenant names, IC, phone or bank numbers; deposits not shown.
- Automated checks: 81 of 81 passing (26 rules + 41 Stage 1 workflow + 14 access).
- Found and fixed while building: the rent roll was creating months back to each tenancy's start date, which would have shown years of false arrears. It now starts at go-live (Jan 2027); earlier months stay in the Master Log and the opening balance.

**Questions for Kelly** (both answered, see above)

**Next**
1. Michelle says go → set up Supabase + Vercel (steps in `docs/SETUP.md`).
3. SQL Account export (needs the import template or a sample file).
4. Kelly's data check, then re-run the import with the real Master Log and enter opening balances.

## 11 Dec 2026 – Project started
**Done**
- Read the Master Log (EXAMPLE): 82 units, 58 owners, 26 projects, 59 tenancies, 212 money lines.
- Database design (Supabase / PostgreSQL): owners, units, rooms, tenants, tenancies, rent-due lines, TMS rules with history, fee types, bank lines, receipts, owner charges, payouts, deposits, opening balances, statements, month locks, document numbers, audit log. Files: `supabase/migrations/`.
- Import script: Master Log → database starting data, plus a data-check list for Kelly. File: `scripts/import_master_log.py`.
- Automated checks: 26 of 26 passing (`tests/test_db.mjs`). They cover the rent roll, TMS on agreed rent with cap, part-month rent, arrears, a tenant-deducted repair, the payout rule, document numbers, duplicate refusal, month lock and the audit log.

**Found in the data** (details in `reports/data_check.xlsx`)
- 58 owners have no 300- code yet.
- 37 units: TMS rate blank (will default to 10%) or different from 10%.
- 25 tenancies have passed their end date (renewed or ending?).
- 29 tenancies have no deposit amount; 18 have no end date; 11 have no start date; 3 have no rent.
- 23 units not yet confirmed as room rental or whole unit; 13 room-rental units have no rooms listed.
- 25 units have no TNB account matched; 32 TNB accounts need checking.
- B29-12: the Master Log says TMS RM360 on RM5,180 total room rent (6.9%), while its SOA says "10%, max RM300". Needs Kelly's call.

**Next**
1. Kelly fills `data_check.xlsx` (owner codes first, then TMS rates and expired tenancies).
2. Set up the accounts: Supabase Pro + Vercel Pro under hiphipmanagement.acc, Singapore region.
3. Build the Stage 1 screens on this database: bank import, matching, receipts, statements, month-end.
4. Get one real bank export and the SQL Account import format to build the importer and exporter against.

**Waiting on Michelle / Kelly**
- Real (non-EXAMPLE) Master Log, when the units data is complete.
- SQL Account import template, or one sample exported file (receipts / payment vouchers).
- Answers to the open rules in `docs/RULES.md`.
- GitHub account connected to Claude (so code is saved with version history).
