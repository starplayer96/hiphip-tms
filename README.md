# Hip Hip Tenant Management System

The internal app for Hip Hip Management Sdn Bhd. It covers rent and utility tracking, owner statements, site jobs and month-end export to SQL Account.

| Folder | What's in it |
|---|---|
| `supabase/migrations/` | Database design, reference data, Stage 1 workflow (0003) and staff access rules (0004). Run in order |
| `supabase/seed/` | Starting data generated from the Master Log |
| `scripts/import_master_log.py` | Builds the seed and the data-check report from a Master Log .xlsx |
| `scripts/apply_data_check.py` | Loads Kelly's answered data check and confirmed payers (writes `supabase/seed/data_check_answers.sql` + a report) |
| `reports/` | `data_check.xlsx` (gaps for Kelly) and `import_summary.json` |
| `tests/` | Throw-away PostgreSQL checks: `test_db.mjs` (rules), `test_stage1.mjs` (bank → statement → close → payout), `test_access.mjs` (who can see and do what), `test_public_bank.mjs` (reading and matching the Public Bank export) |
| `web/` | Staff app (Next.js on Vercel): bank lines, receipt split, arrears and deposits, owner statements with PDF, month-end |
| `docs/SETUP.md` | Steps to go live on Supabase + Vercel (Singapore) |
| `docs/RULES.md` | Agreed rules and the open questions |
| `docs/PROGRESS.md` | Progress log |
| `prototype/index.html` | Clickable design prototype (v3.2) |

## Re-run with a newer Master Log
```
python3 scripts/import_master_log.py path/to/master_log.xlsx
cd tests && npm install && cd .. && node tests/test_db.mjs && node tests/test_stage1.mjs && node tests/test_access.mjs && node tests/test_public_bank.mjs
```

## Run the staff app locally
```
cd web && npm install && cp .env.example .env.local   # fill in the Supabase URL and anon key
npm run dev
```

Private: the seed contains tenant names and contact details. Keep it in the Hip Hip account only and never share it with owners.
