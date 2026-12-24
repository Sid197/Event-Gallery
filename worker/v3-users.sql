-- Apply AFTER v2-personal.sql. No event, key, photo or user is deleted.
CREATE TABLE IF NOT EXISTS eg_user_drive_connection (
  owner_sub TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  iv TEXT NOT NULL CHECK(length(iv)=24),
  ciphertext TEXT NOT NULL,
  connected_at TEXT NOT NULL
);
-- Same encryption key and AAD: the personal account retains its existing Drive.
INSERT OR IGNORE INTO eg_user_drive_connection(owner_sub,email,iv,ciphertext,connected_at)
SELECT owner_sub,email,iv,ciphertext,connected_at FROM eg_drive_connection WHERE id=1;
CREATE TABLE IF NOT EXISTS eg_app_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  registration INTEGER NOT NULL DEFAULT 0 CHECK(registration IN (0,1))
);
INSERT OR IGNORE INTO eg_app_settings(id,registration) VALUES(1,0);
