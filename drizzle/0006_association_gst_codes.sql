-- ASSOCIATION companies: Ledger's GST heads move to their reserved block (1901-1903, 2901-2903, 2911-2913), out of the
-- codes associations number their own heads with in SmartAppt Gold. Data only; nothing posted changes.
CREATE TEMP TABLE gst_moves (old_code text, new_code text, name text, type text);
--> statement-breakpoint
INSERT INTO gst_moves VALUES
  ('1006', '1901', 'Input CGST', 'ASSET'), ('1007', '1902', 'Input SGST', 'ASSET'), ('1008', '1903', 'Input IGST', 'ASSET'),
  ('2005', '2901', 'Output CGST', 'LIABILITY'), ('2006', '2902', 'Output SGST', 'LIABILITY'), ('2007', '2903', 'Output IGST', 'LIABILITY'),
  ('2008', '2911', 'CGST Payable (Reverse Charge)', 'LIABILITY'), ('2009', '2912', 'SGST Payable (Reverse Charge)', 'LIABILITY'),
  ('2010', '2913', 'IGST Payable (Reverse Charge)', 'LIABILITY');
--> statement-breakpoint
-- 1. A template GST head still as it was and never posted to: give it its new code.
UPDATE accounts a SET code = m.new_code, sort_order = a.sort_order + 1000, updated_at = now()
  FROM gst_moves m, companies c
 WHERE c.id = a.company_id AND c.template = 'ASSOCIATION' AND a.code = m.old_code AND a.name = m.name AND a.sub_type = 'GST'
   AND NOT EXISTS (SELECT 1 FROM voucher_lines l WHERE l.account_id = a.id)
   AND NOT EXISTS (SELECT 1 FROM accounts x WHERE x.company_id = a.company_id AND x.code = m.new_code);
--> statement-breakpoint
-- 2. Where a product took the old code over (or the head was used), add the GST head at its new code.
INSERT INTO accounts (company_id, code, name, type, sub_type, is_system, sort_order)
SELECT c.id, m.new_code, m.name, m.type::account_type, 'GST', true, 1000
  FROM companies c CROSS JOIN gst_moves m
 WHERE c.template = 'ASSOCIATION'
   AND NOT EXISTS (SELECT 1 FROM accounts x WHERE x.company_id = c.id AND x.code = m.new_code);
--> statement-breakpoint
-- 3. A product's own account at an old GST code is not one of Ledger's heads.
UPDATE accounts a SET is_system = false, updated_at = now()
  FROM gst_moves m, companies c
 WHERE c.id = a.company_id AND c.template = 'ASSOCIATION' AND a.code = m.old_code AND a.is_system
   AND (a.sub_type IS DISTINCT FROM 'GST' OR a.name <> m.name);
--> statement-breakpoint
DROP TABLE gst_moves;
