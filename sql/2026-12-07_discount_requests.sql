-- Step 3: discount requests and their approval, plus an email log with retry.
-- Run once against the invoice database before deploying this change.

CREATE TABLE IF NOT EXISTS discount_requests (
  id                      SERIAL PRIMARY KEY,
  lead_id                 INTEGER NOT NULL REFERENCES leads(id),
  item_id                 INTEGER NOT NULL REFERENCES items(id),
  item_version            INTEGER NOT NULL,
  price_mode              TEXT NOT NULL,
  gst_rate_bp             INTEGER NOT NULL,
  fee_paise               BIGINT NOT NULL,
  requested_paise         BIGINT NOT NULL,
  requested_by            INTEGER,
  requested_reason        TEXT NOT NULL,
  validity_hours          INTEGER NOT NULL CHECK (validity_hours IN (6, 12, 24, 48, 72)),
  status                  TEXT NOT NULL DEFAULT 'Pending'
                          CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Expired')),
  approved_paise          BIGINT,
  decision_reason         TEXT,
  decided_by              INTEGER,
  decision_channel        TEXT,
  decided_at              TIMESTAMPTZ,
  expires_at              TIMESTAMPTZ,
  customer_email_missing  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS discount_requests_status_idx ON discount_requests (status, expires_at);

-- One row per email attempt. Failed rows are retried until they are sent.
CREATE TABLE IF NOT EXISTS discount_notification_log (
  id              SERIAL PRIMARY KEY,
  request_id      INTEGER REFERENCES discount_requests(id),
  recipient       TEXT,
  kind            TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('Sent', 'Failed', 'Held')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
