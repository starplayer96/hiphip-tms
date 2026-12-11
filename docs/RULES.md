# Hip Hip TMS – agreed rules

Each rule notes where the database enforces it. Last updated 11 Dec 2026 (Stage 1 workflow added).

## Money rules
| # | Rule | Source | Enforced by |
|---|------|--------|-------------|
| R1 | TMS default is **10%**. | Kelly | `tms_rule.rate` default 0.10 |
| R2 | TMS is calculated on the **tenancy agreement rent**, not cash received. The tenancy agreement rent is the correct amount. | Kelly, Michelle | `tms_amount()` uses `rent_due`, which comes from `tenancy.agreed_rent` |
| R3 | A rate other than 10%, or a cap, must have a reason. History is kept, and each month uses the rule in force then. | Design review | `tms_rule.reason` not blank; `effective_from` |
| R4 | Payout rule: deduct everything first, then pay out only what is above zero. A minus balance carries forward as owed by the owner. | Design review | `unit_month()` |
| R5 | Deposits are held. They are never owner income and never paid out. | SOA review | `fee_type.income_to = 'deposit_held'`; excluded from `unit_month()` |
| R6 | A tenant who deducts an approved repair from rent: record the full agreed rent IN (cash + repair) and the repair OUT. | Kelly, v3.2 | fee `tenant_paid_repair` + owner charge |
| R7 | Agent remittance: expected net = gross − agent fee. Record gross IN and agent fee OUT. Any difference needs a reason. | Design review | `receipt.via_agent_id`; check built in Stage 1 screens |
| R8 | One **unit** = one 300- code (an owner with four units has four codes; a few codes cover several units, e.g. one code for three Almas units). | Data check 11 Dec 2026 (SQL customer list) | `unit.sql_code`, `unit.rent_code` |
| R9 | Each month is paid out once, and only when matched to a bank line. | Design review | `payout` unique (unit, period) and unique bank line |
| R10 | A payout is ticked only against the approved statement for that month, for exactly its amount. It may be paid after the month is closed. | Stage 1 build | `tick_bank_line()`; `forbid_locked_payout()` |
| R11 | Rent shows on the owner statement in the month the money reached the bank (the date on the bank statement), so nothing is paid out to an owner in advance. It still clears the tenant's oldest unpaid month first, so arrears stay up to date. | Confirmed 11 Dec 2026 | `tick_bank_line()`, `post_split_receipt()` |
| R12 | The rent roll starts at go-live (1 Jan 2027). Earlier months stay in the Master Log; the opening balance carries them. | Stage 1 build | `app_setting.go_live`; `generate_rent_roll()` |
| R13 | A receipt can't post more rent to a month than is owed for it. | Stage 1 build | `tick_bank_line()`, `post_split_receipt()` |
| R14 | Deposits: one transfer equal to security + utility deposit is split into both and held. | Stage 1 build | `tick_bank_line()`; `v_deposits_held` |

## Control rules
| # | Rule | Enforced by |
|---|------|-------------|
| C1 | Document numbers are never reused (a cancelled document is marked VOID). | `doc_no` unique; `next_doc_no()` |
| C2 | The same bank line can't be imported twice. | `bank_line.dedupe_key` unique |
| C3 | A bank line can't be ticked without a category. | check constraints |
| C4 | Past months are locked. Corrections go into the current month as an adjustment with a reason. | `month_lock` + triggers; `owner_charge.reason` |
| C5 | Every change records who made it and when. | `audit_log` triggers |
| C6 | Owner statements never show IC, phone or bank numbers. | Kept in `tenant_private` / `owner_private`; statement code never reads them |
| C7 | The Master Log is internal and never linked from owner folders. | Imported to `legacy_log` as history only |
| C8 | Only four statuses: Waiting for bank match, Waiting for tick, Posted, Needs attention. | `bank_line.status` check |
| C9 | Nothing posts by itself. The matcher only suggests; a person ticks. | `auto_match()` sets "Waiting for tick" at most |
| C10 | A month closes only when every blocking check is zero (bank lines posted, TMS posted, fees with an owner, statements built and approved). | `month_end_checks()`, `close_month()` |
| C11 | Only Kelly/Michelle (admin) approve statements and close a month. Accounts staff import, tick, split, post TMS, build statements. CS and site staff read only in Stage 1. | `0004_supabase_access.sql` |
| C12 | Only people on the staff list can sign in and see anything. Bank details, IC and phone are admin-only. Nobody can delete money records. | `0004_supabase_access.sql` (row level security) |
| C13 | Raw bank text never goes on an owner statement (it can carry names, masked account and IC/passport numbers). Charges show the payee or category name instead. Masked account numbers are dropped when the bank file is read. | `tick_bank_line()`; `web/lib/bank-file.mjs` |
| C14 | Matching only suggests. A one-word tenant name ("Sabrina") or a unit with several rooms is never enough on its own: it goes to Needs attention for a person to confirm. | `auto_match()` |

## Still open (ask Kelly)
1. Where an agreement has a cap (e.g. B29-12 "max RM300"), does the cap still apply over the 10% rule?
2. Is TMS charged in months the tenant didn't pay? (Today the database charges on rent **due**, per R2.)
3. TMS for part months: prorated with the rent? (Today: yes, because the rent-due line is prorated.)
4. Whose income is each fee: stamping, agreement, booking, cleaning? (Marked `to_confirm`.)
5. Agent fee on renewals: charged or not, and how much?
6. The Master Log has unit rates that aren't 10% (8.8%, 6.9%, 4.2% …). Kept as-is until each is confirmed (see `reports/data_check.xlsx`, TMS rates tab).

## SQL Account import (from Kelly's v6.9, 2025 method)
- Tenant money = Customer Payment (OR) on the owner's 300- code; payouts and deposit refunds = Customer Refund (PV) on the same code; JMB and repair suppliers = Supplier Payment (400- codes); everything else = Cash Book PV/OR to a GL. Payment method 310-000 = Public Bank. Mapping tables: sql_gl_map, sql_supplier, sql_loan, project.jmb_supplier_code.
