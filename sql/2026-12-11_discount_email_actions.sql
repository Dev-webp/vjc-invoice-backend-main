-- Secure, expiring email decision links for discount requests.
-- Run once against the invoice database before deploying this change.
-- Set DISCOUNT_APPROVAL_APP_URL to the public frontend origin if it differs from
-- https://invoice.vjcoverseas.com (local development defaults to localhost:5173).

ALTER TABLE discount_requests
  ADD COLUMN IF NOT EXISTS decision_channel TEXT;

CREATE TABLE IF NOT EXISTS discount_email_action_tokens (
  id              BIGSERIAL PRIMARY KEY,
  request_id      INTEGER NOT NULL REFERENCES discount_requests(id) ON DELETE CASCADE,
  token_hash      CHAR(64) NOT NULL UNIQUE,
  recipient       TEXT NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  used_at         TIMESTAMPTZ,
  used_action     TEXT CHECK (used_action IN ('approve', 'reject')),
  revoked_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS discount_email_action_tokens_request_idx
  ON discount_email_action_tokens (request_id, expires_at);
