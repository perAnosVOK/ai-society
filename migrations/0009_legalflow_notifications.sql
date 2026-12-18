-- Only a single designated, already authorized chat receives operational notifications.
CREATE TABLE IF NOT EXISTS legalflow_notification_recipient (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  chat_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS legalflow_notification_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  revision INTEGER NOT NULL DEFAULT 0,
  fingerprint TEXT NOT NULL DEFAULT '',
  last_outbox_id TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO legalflow_notification_state(singleton) VALUES(1);
