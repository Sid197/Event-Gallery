-- Non-destructive migration. Existing users, event keys, folders and photos remain unchanged.
CREATE TABLE IF NOT EXISTS eg_drive_connection (
  id INTEGER PRIMARY KEY CHECK(id=1),
  owner_sub TEXT NOT NULL,
  email TEXT NOT NULL,
  iv TEXT NOT NULL CHECK(length(iv)=24),
  ciphertext TEXT NOT NULL,
  connected_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS eg_drive_oauth (
  state_hash TEXT PRIMARY KEY CHECK(length(state_hash)=64),
  owner_sub TEXT NOT NULL,
  nonce TEXT NOT NULL,
  verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS eg_drive_oauth_expiry ON eg_drive_oauth(expires_at);
