# Hip Hip TMS – going live on Supabase and Vercel

Do these only after Michelle says go. Nothing here has been run yet.

## 1. Supabase (database and sign-in)
1. Create a Supabase project under the Hip Hip account, region **Southeast Asia (Singapore)**, Pro plan.
2. SQL editor: run the files in `supabase/migrations/` in order (0001, 0002, 0003, 0004, 0005).
3. Load the starting data: `supabase/seed/master_log_seed.sql`, then `supabase/seed/data_check_answers.sql` (built by `scripts/apply_data_check.py` from Kelly's answered data check and the confirmed bank-line payers). Re-run both scripts with the latest sheets first. Then run `supabase/seed/after_seed.sql` (JMB supplier codes).
4. Add the staff list: `insert into app_user(email, full_name, role) values ('kelly@…','Kelly','admin'), …;`
   Roles: `admin` (approve, close month), `accounts` (import, tick, split, TMS, build statements), `cs`, `site` (read only for now).
5. Authentication > Users > Add user > **Create new user**: the same emails, a starting password each, tick **Auto Confirm User** (no email is sent). Staff sign in with email + password and can change it under "Change password". Sign-ups: turn **off**. The emailed sign-in link stays as a "forgot password" fallback (free Supabase email allows only about 2 emails an hour).
6. Authentication > URL configuration: site URL = the Vercel address; add `https://<vercel-address>/auth/callback` as a redirect URL.
7. Enter the opening balances for 1 Jan 2027 (`opening_balance`), confirmed by Kelly, with the workings file link.

## 2. Vercel (the staff app)
1. New project from the code, root directory `web/`, region **Singapore (sin1)**, Pro plan.
2. Environment variables (from Supabase > Project settings > API): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
   Never put the service-role key in Vercel.
3. Deploy, then sign in with a staff email.

## 3. First month (January 2027, run in parallel with the Google Sheet)
1. Bank lines: import the Public Bank CSV. Fix "Needs attention", check suggestions, tick.
2. Month-end: Rent roll → Post TMS → Build statements → Kelly approves → Close.
3. Compare every statement with the Sheet. Differences go on the progress log.
