-- Templates imported from VJC Overseas Digital Agreements.pdf.
INSERT INTO agreement_templates (service_key, name, version, defaults)
VALUES
  ('VISA_GENERAL', 'Visa Service Agreement', 1,
   '{"draw_frame":false,"company_countries":"Canada, Australia, USA & Germany"}'),
  ('RESUME_MARKETING', 'Resume Marketing Services Agreement', 1,
   '{"draw_frame":false,"service_duration_months":4,"payment_terms":"including taxes / GST as per management fee rules"}'),
  ('CANADA_DEPENDENT', 'Canada PR Dependent Visa', 1,
   '{"draw_frame":false,"country":"Canada","visa_type":"PR Dependent Visa"}'),
  ('AUSTRALIA_PR', 'Australia PR Visa', 1,
   '{"draw_frame":false,"country":"Australia","visa_type":"Australia PR"}'),
  ('CANADA_PR', 'Canada PR Visa', 1,
   '{"draw_frame":false,"country":"Canada","visa_type":"Canada PR"}')
ON CONFLICT (service_key) DO NOTHING;
