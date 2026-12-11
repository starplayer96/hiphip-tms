-- Reference data agreed so far. Items marked to_confirm wait for Kelly (docs/RULES.md).

insert into fee_type(code, name, charged_to, income_to, doc_prefix) values
 ('rent',               'Rent',                              'tenant', 'owner_account',  'OR'),
 ('security_deposit',   'Security deposit',                  'tenant', 'deposit_held',   'OR'),
 ('utility_deposit',    'Utility deposit',                   'tenant', 'deposit_held',   'OR'),
 ('tenant_paid_repair', 'Repair paid by tenant from rent',   'tenant', 'owner_account',  null),
 ('stamping_fee',       'Stamping fee',                      'tenant', 'to_confirm',     'ST'),
 ('agreement_fee',      'Agreement fee',                     'tenant', 'to_confirm',     null),
 ('booking_fee',        'Booking fee',                       'tenant', 'to_confirm',     'OR'),
 ('cleaning_fee',       'Cleaning fee',                      'tenant', 'to_confirm',     'CW'),
 ('agent_fee',          'Agent fee (new tenancy)',           'owner',  'company_income', 'ACOM'),
 ('tms',                'Tenant management fee',             'owner',  'company_income', 'TMS'),
 ('repair',             'Repair',                            'payer_on_quotation', 'pass_through', 'MCW');

insert into category(code, name, direction, posts_as, gl_code, owner_side) values
 ('rent_received',        'Rent received',                                 'IN',  'OR',        null,      true),
 ('deposit_received',     'Deposit received',                              'IN',  'OR',        null,      true),
 ('agent_remittance',     'Agent remittance (net of agent fee)',           'IN',  'OR+ACOM',   null,      true),
 ('owner_money_in',       'Owner money in',                                'IN',  'OR',        null,      true),
 ('bill_paid_for_owner',  'Bill paid for owner (TNB, IWK, water, internet)','OUT', 'CB_PV',     null,      true),
 ('maintenance',          'Condo maintenance and sinking fund',            'OUT', 'CB_PV',     null,      true),
 ('repair_paid',          'Repair or cleaning paid',                       'OUT', 'PV',        null,      true),
 ('owner_payout',         'Rental returned to owner',                      'OUT', 'PV',        null,      true),
 ('deposit_refund',       'Deposit refund',                                'OUT', 'PV',        null,      true),
 ('referral_fee',         'Referral fee',                                  'OUT', 'PV',        '930-000', false),
 ('loan_instalment',      'Loan instalment',                               'OUT', 'PV',        null,      false),
 ('staff_claim',          'Staff claim',                                   'OUT', 'PV',        null,      false),
 ('bank_charge',          'Bank charge',                                   'OUT', 'PV',        null,      false),
 ('other',                'Other (reason required)',                       'BOTH','JV',        null,      false);

insert into payee(name, match_keyword, category_code, gl_code, notes) values
 ('Hooray Management', 'HOORAY',      'referral_fee',        '930-000', 'Referral fees'),
 ('TNB',               'TNB',         'bill_paid_for_owner', null,      'Unit found by TNB account number'),
 ('Indah Water (IWK)', 'INDAH WATER', 'bill_paid_for_owner', null,      'Unit found by IWK account number'),
 ('IWK',               'IWK',         'bill_paid_for_owner', null,      'Unit found by IWK account number'),
 ('Ranhill SAJ',       'SAJ',         'bill_paid_for_owner', null,      'Unit found by water account number');

-- Numbering formats from the Master Log "Numbers" tab
insert into doc_series(doc_type, format, note) values
 ('INV',  'INV-{YYMM}-{NNNN}',  'Rental invoice to tenant'),
 ('OR',   'OR/{YY}/{MM}{NNN}',  'Official receipt, one per receipt'),
 ('TMS',  'TMS-{YYMM}/{NNNN}',  'Tenant management fee, one per fee'),
 ('DNRE', 'DNRE-{YYMM}-{NNN}',  'Reimbursement (utilities, sinking fund); never reuse'),
 ('CW',   'CW-{YYMM}-{NNN}',    'Cleaning'),
 ('MCW',  'MCW-{YYMM}-{NNNN}',  'Maintenance job / repair invoice'),
 ('PV',   'PV-{YYMM}-{NNN}',    'Owner payout'),
 ('RF',   'RF-{YYMM}-{NNN}',    'Deposit refund'),
 ('ACOM', 'ACOM-{YYMM}/{NNNN}', 'Agent commission (new tenancy)');
