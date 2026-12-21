-- Client e-signature link for agreements.
-- sign_token: public, unguessable, no expiry. Works only while status='Generated'.
-- signature_image / signer_name: set when the client signs digitally (draw or type).
-- sign_method gains 'E-Sign' (digital) and 'Client Upload' (client uploaded a signed scan).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE agreements ADD COLUMN IF NOT EXISTS sign_token TEXT;
ALTER TABLE agreements ADD COLUMN IF NOT EXISTS signature_image TEXT;
ALTER TABLE agreements ADD COLUMN IF NOT EXISTS signer_name TEXT;

ALTER TABLE agreements DROP CONSTRAINT IF EXISTS agreements_sign_method_check;
ALTER TABLE agreements ADD CONSTRAINT agreements_sign_method_check
  CHECK (sign_method IN ('Physical','Uploaded','E-Sign','Client Upload'));

CREATE UNIQUE INDEX IF NOT EXISTS agreements_sign_token_uidx
  ON agreements (sign_token) WHERE sign_token IS NOT NULL;

-- Backfill tokens for rows created before this migration.
UPDATE agreements SET sign_token = encode(gen_random_bytes(20), 'hex')
WHERE sign_token IS NULL;
