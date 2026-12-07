-- Existing services already carry a GST percentage in items.gst (for example '18').
-- Copy it into the new gst_rate_bp column (18 -> 1800) so the services already used in Quotes
-- work for discounts and invoices without being re-entered.
-- price_mode stays 'exclusive': Quotes already adds GST on top of the price.
-- Services with a missing or non-numeric rate are left empty so they are flagged, not guessed.
-- Run ONCE after 2026-12-07_items_pricing_versions_audit.sql.
UPDATE items
   SET gst_rate_bp = ROUND(gst::text::numeric * 100)::int
 WHERE gst_rate_bp IS NULL
   AND gst IS NOT NULL
   AND gst::text ~ '^[0-9]+(\.[0-9]+)?$'
   AND gst::text::numeric BETWEEN 0 AND 100;
