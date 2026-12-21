-- Run against the dedicated Event Gallery D1 database.
CREATE TABLE IF NOT EXISTS eg_organizers (
  email TEXT PRIMARY KEY CHECK(email=lower(trim(email)) AND length(email) BETWEEN 3 AND 254),
  google_sub TEXT UNIQUE,
  role TEXT NOT NULL CHECK(role IN ('owner','organizer')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS eg_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 100),
  kind TEXT NOT NULL CHECK(kind IN ('Trip','Wedding','Birthday','Family function','Other')),
  event_date TEXT,
  drive_folder_id TEXT NOT NULL UNIQUE,
  event_key TEXT NOT NULL UNIQUE CHECK(length(event_key)=64),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS eg_photos (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES eg_events(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 180),
  mime TEXT NOT NULL CHECK(mime IN ('image/jpeg','image/png','image/webp','image/heic','image/heif')),
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 10485760),
  drive_file_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS eg_photos_event ON eg_photos(event_id, created_at);
CREATE INDEX IF NOT EXISTS eg_events_owner ON eg_events(owner_id);
