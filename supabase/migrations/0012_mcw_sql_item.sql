-- MCW in the SQL Account invoice file (user, 12 Dec 2026): GL 500-002, no item code. Confirmed.
update sql_item set item_code = null, account = '500-002', confirmed = true,
       note = 'MCW: GL 500-002 SALES-MAINTENANCE & CLEANING WORK, no item code (confirmed 12 Dec 2026)'
 where kind = 'repair';
