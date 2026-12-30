-- Bind each service-master item to the agreement template used for its invoice lines.
ALTER TABLE items
  ADD COLUMN IF NOT EXISTS agreement_service_key TEXT
  REFERENCES agreement_templates(service_key) ON DELETE SET NULL;

-- Only auto-map unambiguous exact service/template name matches.
WITH matches AS (
  SELECT i.id, MIN(t.service_key) AS service_key
  FROM items i
  JOIN agreement_templates t
    ON LOWER(BTRIM(i.service_name)) = LOWER(BTRIM(t.name))
    OR LOWER(BTRIM(i.service_name)) = LOWER(BTRIM(COALESCE(t.defaults->>'service_label', '')))
  WHERE i.agreement_service_key IS NULL
  GROUP BY i.id
  HAVING COUNT(DISTINCT t.service_key) = 1
)
UPDATE items i
SET agreement_service_key = matches.service_key
FROM matches
WHERE i.id = matches.id;
