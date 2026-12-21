-- Consultant-uploaded scan of the printed bond paper agreement.
-- The client signing link shows THIS scan; the digital signature is composited onto it.
ALTER TABLE agreements ADD COLUMN IF NOT EXISTS scan_data BYTEA;
ALTER TABLE agreements ADD COLUMN IF NOT EXISTS scan_name TEXT;
ALTER TABLE agreements ADD COLUMN IF NOT EXISTS scan_mime TEXT;
