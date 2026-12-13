const MAX_USER_STATE_LENGTH = 16 * 1024;

function getUserId(value) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("Telegram user id must be a positive safe integer.");
  }
  return String(value);
}

function requireDatabase(database) {
  if (!database || typeof database.prepare !== "function") {
    throw new Error("D1 binding DB is not configured.");
  }
  return database;
}

export async function ensureUser(database, telegramUserId) {
  const db = requireDatabase(database);
  const userId = getUserId(telegramUserId);
  await db
    .prepare("INSERT INTO bot_users (telegram_user_id) VALUES (?) ON CONFLICT (telegram_user_id) DO NOTHING")
    .bind(userId)
    .run();
}

export async function getUserState(database, telegramUserId) {
  const db = requireDatabase(database);
  const userId = getUserId(telegramUserId);
  const row = await db
    .prepare("SELECT state_json FROM bot_users WHERE telegram_user_id = ?")
    .bind(userId)
    .first();

  return row ? JSON.parse(row.state_json) : null;
}

export async function saveUserState(database, telegramUserId, state) {
  const db = requireDatabase(database);
  const userId = getUserId(telegramUserId);
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new TypeError("User state must be a JSON object.");
  }

  const stateJson = JSON.stringify(state);
  if (stateJson.length > MAX_USER_STATE_LENGTH) {
    throw new RangeError("User state exceeds the 16 KiB limit.");
  }

  await db
    .prepare(
      `INSERT INTO bot_users (telegram_user_id, state_json, created_at, updated_at)
       VALUES (?, ?, unixepoch(), unixepoch())
       ON CONFLICT (telegram_user_id) DO UPDATE
       SET state_json = excluded.state_json, updated_at = excluded.updated_at
       WHERE bot_users.state_json <> excluded.state_json`,
    )
    .bind(userId, stateJson)
    .run();
}
