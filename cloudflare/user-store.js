const MAX_USER_STATE_LENGTH = 16 * 1024;
const TELEGRAM_USERNAME_PATTERN = /^[A-Za-z0-9_]{5,32}$/;

function getUserId(value) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("Telegram user id must be a positive safe integer.");
  }
  return String(value);
}

function normalizeUsername(value) {
  return typeof value === "string" && TELEGRAM_USERNAME_PATTERN.test(value)
    ? value
    : null;
}

function normalizeDisplayName(value) {
  if (typeof value !== "string") return null;
  const name = value
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64)
    .trim();
  return name || null;
}

function getIdentityFields(username, firstName) {
  const fields = [];
  const normalizedUsername = normalizeUsername(username);
  const normalizedFirstName = normalizeDisplayName(firstName);

  if (normalizedUsername) fields.push({ path: "$.username", value: normalizedUsername });
  if (normalizedFirstName) fields.push({ path: "$.first_name", value: normalizedFirstName });
  return fields;
}

function requireDatabase(database) {
  if (!database || typeof database.prepare !== "function" || typeof database.batch !== "function") {
    throw new Error("D1 binding DB is not configured.");
  }
  return database;
}

function readBalance(stateJson) {
  const state = JSON.parse(stateJson);
  const balance = state?.balance;
  return Number.isSafeInteger(balance) && balance >= 0 ? balance : 0;
}

export async function ensureUser(database, telegramUserId) {
  const db = requireDatabase(database);
  const userId = getUserId(telegramUserId);
  await db
    .prepare("INSERT INTO bot_users (telegram_user_id) VALUES (?) ON CONFLICT (telegram_user_id) DO NOTHING")
    .bind(userId)
    .run();
}

export async function getOrCreateUserBalance(
  database,
  telegramUserId,
  telegramUsername = null,
  telegramFirstName = null,
) {
  const db = requireDatabase(database);
  const userId = getUserId(telegramUserId);
  const identity = getIdentityFields(telegramUsername, telegramFirstName);
  const statements = [
    db
      .prepare("INSERT INTO bot_users (telegram_user_id) VALUES (?) ON CONFLICT (telegram_user_id) DO NOTHING")
      .bind(userId),
  ];

  if (identity.length > 0) {
    const assignments = identity.map((field) => `'${field.path}', ?`).join(", ");
    const changed = identity
      .map((field) => `COALESCE(json_extract(state_json, '${field.path}'), '') <> ?`)
      .join(" OR ");
    const values = identity.map((field) => field.value);
    statements.push(
      db
        .prepare(
          `UPDATE bot_users
           SET state_json = json_set(state_json, ${assignments}),
               updated_at = unixepoch()
           WHERE telegram_user_id = ?
             AND (${changed})`,
        )
        .bind(...values, userId, ...values),
    );
  }

  statements.push(
    db
      .prepare("SELECT state_json FROM bot_users WHERE telegram_user_id = ?")
      .bind(userId),
  );

  const results = await db.batch(statements);
  const row = results[results.length - 1]?.results?.[0];
  if (!row) throw new Error("Could not load the user's profile.");
  return readBalance(row.state_json);
}

export async function incrementUserBalance(
  database,
  telegramUserId,
  callbackQueryId,
  telegramUsername = null,
  telegramFirstName = null,
) {
  const db = requireDatabase(database);
  const userId = getUserId(telegramUserId);
  const identity = getIdentityFields(telegramUsername, telegramFirstName);
  if (typeof callbackQueryId !== "string" || callbackQueryId.length === 0 || callbackQueryId.length > 256) {
    throw new TypeError("Telegram callback query id is invalid.");
  }

  const identitySet = identity.map((field) => `, '${field.path}', ?`).join("");
  const identityValues = identity.map((field) => field.value);
  const updateStatement = db
    .prepare(
      `UPDATE bot_users
       SET state_json = json_set(
             state_json,
             '$.balance',
             CAST(COALESCE(json_extract(state_json, '$.balance'), 0) AS INTEGER) + 1,
             '$.last_click_id',
             ?${identitySet}
           ),
           updated_at = unixepoch()
       WHERE telegram_user_id = ?
         AND COALESCE(json_extract(state_json, '$.last_click_id'), '') <> ?`,
    )
    .bind(callbackQueryId, ...identityValues, userId, callbackQueryId);

  const results = await db.batch([
    db
      .prepare("INSERT INTO bot_users (telegram_user_id) VALUES (?) ON CONFLICT (telegram_user_id) DO NOTHING")
      .bind(userId),
    updateStatement,
    db
      .prepare("SELECT state_json FROM bot_users WHERE telegram_user_id = ?")
      .bind(userId),
  ]);
  const row = results[2]?.results?.[0];
  if (!row) throw new Error("Could not load the user's profile.");
  return readBalance(row.state_json);
}

export async function getTopUsers(database) {
  const db = requireDatabase(database);
  const result = await db
    .prepare(
      `SELECT
         telegram_user_id,
         CAST(COALESCE(json_extract(state_json, '$.balance'), 0) AS INTEGER) AS balance,
         json_extract(state_json, '$.username') AS username,
         json_extract(state_json, '$.first_name') AS first_name
       FROM bot_users
       WHERE CAST(COALESCE(json_extract(state_json, '$.balance'), 0) AS INTEGER) > 0
       ORDER BY balance DESC, telegram_user_id ASC
       LIMIT 10`,
    )
    .all();

  return (result?.results || []).map((row) => ({
    telegramUserId: String(row.telegram_user_id),
    balance: Number(row.balance),
    username: normalizeUsername(row.username),
    firstName: normalizeDisplayName(row.first_name),
  }));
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
