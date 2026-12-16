CREATE TABLE IF NOT EXISTS setup_redemptions (
  token_hash text PRIMARY KEY, redeemed_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY, kind text NOT NULL, actor text NOT NULL,
  expires timestamptz NOT NULL, flow jsonb, candidate text
);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS admin_checked timestamptz NOT NULL DEFAULT now();
CREATE TABLE IF NOT EXISTS integrations (
  name text PRIMARY KEY, encrypted text NOT NULL, updated timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS books (
  id uuid PRIMARY KEY, name text NOT NULL, groups jsonb NOT NULL,
  contacts jsonb NOT NULL, review jsonb, version integer NOT NULL DEFAULT 1,
  refreshed timestamptz NOT NULL DEFAULT now(), checked timestamptz DEFAULT now(), error text
);
CREATE UNIQUE INDEX IF NOT EXISTS unique_book_name ON books(lower(name));
CREATE TABLE IF NOT EXISTS assignments (
  book uuid REFERENCES books(id) ON DELETE CASCADE, target text NOT NULL,
  name text NOT NULL, devices jsonb NOT NULL, checked timestamptz DEFAULT now(),
  PRIMARY KEY(book,target)
);
CREATE TABLE IF NOT EXISTS audit (
  at timestamptz DEFAULT now(), actor text NOT NULL, action text NOT NULL, target text
);

-- Existing previews always migrate as drafts. A null pilot on a live rule means
-- that IT has explicitly opted into tracking the entire Jamf group.
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS live boolean NOT NULL DEFAULT false;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS pilot text;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS failure text;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS devices (
  id text PRIMARY KEY, name text NOT NULL, blocked boolean NOT NULL DEFAULT false,
  account uuid UNIQUE, verifier text, pending text, profile text,
  state text NOT NULL DEFAULT 'inactive', error text,
  last_read timestamptz, changed timestamptz DEFAULT now(),
  attempted timestamptz, attempts int NOT NULL DEFAULT 0, retry_at timestamptz,
  observed timestamptz
);
CREATE TABLE IF NOT EXISTS dav_versions (
  revision text PRIMARY KEY, entries jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS dav_history (
  account uuid NOT NULL, token text NOT NULL, revision text NOT NULL REFERENCES dav_versions(revision),
  created timestamptz DEFAULT now(), PRIMARY KEY(account,token)
);
CREATE TABLE IF NOT EXISTS incidents (
  kind text PRIMARY KEY, count integer NOT NULL, opened timestamptz NOT NULL DEFAULT now(),
  sent timestamptz, retry_at timestamptz, error text
);
CREATE TABLE IF NOT EXISTS tasks (
 name text PRIMARY KEY, attempted timestamptz DEFAULT now(), success timestamptz, error text
);
CREATE OR REPLACE VIEW device_grants AS
 SELECT DISTINCT a.book,a.target,a.checked,d.member->>'id' AS device,d.member->>'name' AS name
 FROM assignments a CROSS JOIN LATERAL jsonb_array_elements(a.devices) AS d(member)
 WHERE a.live AND (a.pilot IS NULL OR a.pilot=d.member->>'id');
