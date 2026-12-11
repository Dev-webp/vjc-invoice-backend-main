-- Repair legacy services that have GST percentage but no server-side GST basis points.
UPDATE items
SET gst_rate_bp = CASE
  WHEN gst_rate_bp IS NOT NULL THEN gst_rate_bp
  WHEN gst IS NOT NULL AND BTRIM(gst::TEXT) <> '' THEN ROUND(gst::NUMERIC * 100)::INTEGER
  ELSE 1800
END,
price_mode = COALESCE(NULLIF(price_mode, ''), 'exclusive'),
active = COALESCE(active, TRUE),
status = CASE
  WHEN COALESCE(active, TRUE) THEN 'Active'
  ELSE 'Inactive'
END;
