CREATE TABLE IF NOT EXISTS bot_users (
  telegram_user_id TEXT PRIMARY KEY NOT NULL,
  state_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) WITHOUT ROWID;
