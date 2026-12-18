CREATE TABLE IF NOT EXISTS zero_notification_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  revision INTEGER NOT NULL DEFAULT 0,
  fingerprint TEXT NOT NULL DEFAULT '',
  last_digest_day TEXT,
  last_outbox_id TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO zero_notification_state(singleton) VALUES(1);
