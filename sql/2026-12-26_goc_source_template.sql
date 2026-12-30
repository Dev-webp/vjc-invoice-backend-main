-- Add a distinct source-PDF Germany Opportunity Card agreement without replacing the legacy GOC.
INSERT INTO agreement_templates (service_key, name, version, defaults)
VALUES (
  'GOC_PDF',
  'Germany Opportunity Card (Source PDF)',
  1,
  '{"draw_frame":false,"country":"Germany","visa_type":"Germany Opportunity Card","service_label":"Germany Opportunity Card","blocked_account_text":"14 to 15 lakh","refund_days_text":"45 to 60 working days"}'
)
ON CONFLICT (service_key) DO NOTHING;
