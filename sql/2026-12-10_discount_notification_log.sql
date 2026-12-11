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

CREATE INDEX IF NOT EXISTS discount_notification_log_retry_idx
  ON discount_notification_log (status, attempts, id);
