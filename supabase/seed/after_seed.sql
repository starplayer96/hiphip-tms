-- Run after master_log_seed.sql and data_check_answers.sql.
-- 0003 sets the JMB supplier codes, but on a fresh database the projects
-- don't exist yet at that point, so set them again once the seed is in.
update project set jmb_supplier_code='400-B0006' where name ilike 'Paradiso%';
update project set jmb_supplier_code='400-B0003' where name ilike 'Almas%';
update project set jmb_supplier_code='400-B0002' where name ilike 'Meridin%';
update project set jmb_supplier_code='400-B0005' where name ilike 'One Medini%';
update project set jmb_supplier_code='400-B0004' where name ilike 'Season Larkin%';
update project set jmb_supplier_code='400-P0003' where name ilike 'Ujana%';
update project set jmb_supplier_code='400-P0001' where name ilike 'Suria Mas%';
update project set jmb_supplier_code='400-P0004' where name ilike 'Larkin Residence%';

-- Clearer placeholder tenant names (12 Dec 2026): these show on receipts and owner statements.
update tenant set full_name = 'Tenant name not on file' where full_name in ('(not in sheet)', '(not stated in SOA)');
update tenant set full_name = 'Mohd Asyraf' where full_name = 'Mohd Asyraf (per rent check; SOA tenant blank)';
