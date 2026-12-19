const LIMIT = 9_000_000_000_000;
const ITEMS = {
  charm: { name: "🪙 Талисман", price: 100, description: "+1 за клик", power: 1 },
  glove: { name: "👆 Перчатка", price: 500, description: "+3 за клик", power: 3 },
  piggy: { name: "💰 Копилка", price: 1500, description: "+10% к доходу" },
  boost: { name: "⚡ Усилитель", price: 3000, description: "×2 дохода на 15 минут", duration: 900 },
  auto: { name: "🤖 Автокликер", price: 10000, description: "1 клик/с на 30 минут", duration: 1800 },
  artifact: { name: "💎 Артефакт", price: 50000, description: "+25 за клик", power: 25 },
};

export { ITEMS };

function integer(value) {
  return Number.isSafeInteger(value) && value >= 0 ? Math.min(value, LIMIT) : 0;
}

function normalize(raw) {
  const balance = integer(raw.balance);
  return {
    ...raw,
    balance,
    lifetime: Math.max(balance, integer(raw.lifetime ?? balance)),
    cycle: integer(raw.cycle ?? balance),
    prestige: Math.min(integer(raw.prestige), 1000),
    items: Array.isArray(raw.items) ? raw.items.filter((key) => Object.hasOwn(ITEMS, key) && !ITEMS[key].duration) : [],
    boostUntil: integer(raw.boostUntil),
    autoUntil: integer(raw.autoUntil),
    settledAt: integer(raw.settledAt),
    fraction: integer(raw.fraction) % 1000,
    nextClickAt: integer(raw.nextClickAt),
    recentActions: Array.isArray(raw.recentActions) ? raw.recentActions.filter((id) => typeof id === "string").slice(-128) : [],
  };
}

export function prestigeGoal(level) {
  const first = [100000, 250000, 500000, 1000000];
  return first[level] ?? Math.min(LIMIT, 1000000 * (level - 2) ** 2);
}

function clickUnits(state, time) {
  const base = 1 + state.items.reduce((sum, key) => sum + (ITEMS[key].power || 0), 0);
  const piggy = state.items.includes("piggy") ? 110 : 100;
  return base * piggy * (10 + state.prestige) * (time < state.boostUntil ? 2 : 1);
}

function earn(state, units) {
  const total = units + state.fraction;
  const amount = Math.floor(total / 1000);
  state.fraction = total % 1000;
  const gain = Math.min(amount, LIMIT - state.balance, LIMIT - state.lifetime, LIMIT - state.cycle);
  state.balance += gain;
  state.lifetime += gain;
  state.cycle += gain;
}

function settle(state, now) {
  const start = state.settledAt || now;
  const end = Math.min(now, state.autoUntil);
  if (end > start) {
    const split = Math.max(start, Math.min(end, state.boostUntil));
    earn(state, (split - start) * clickUnits(state, start) + (end - split) * clickUnits(state, split));
  }
  state.settledAt = now;
}

function applyAction(state, action, now, nowMs) {
  if (!action) return "";
  if (action.type === "click") {
    if (nowMs < state.nextClickAt) return "Подожди немного.";
    state.nextClickAt = nowMs + 500;
    earn(state, clickUnits(state, now));
    return "";
  }
  if (action.type === "buy") {
    if (!Object.hasOwn(ITEMS, action.key)) return "Предмет не найден.";
    const item = ITEMS[action.key];
    if ((!item.duration && state.items.includes(action.key)) ||
        (action.key === "boost" && state.boostUntil > now) ||
        (action.key === "auto" && state.autoUntil > now)) return "Предмет уже активен.";
    if (state.balance < item.price) return "Недостаточно монет.";
    state.balance -= item.price;
    if (action.key === "boost") state.boostUntil = now + item.duration;
    else if (action.key === "auto") state.autoUntil = now + item.duration;
    else state.items.push(action.key);
    return "Покупка выполнена.";
  }
  if (action.type === "prestige") {
    if (action.level !== state.prestige || state.prestige >= 1000) return "Уровень уже изменился.";
    if (state.cycle < prestigeGoal(state.prestige)) return "Недостаточно заработано за цикл.";
    state.prestige += 1;
    state.balance = 0;
    state.cycle = 0;
    state.fraction = 0;
    state.nextClickAt = 0;
    state.items = [];
    state.boostUntil = 0;
    state.autoUntil = 0;
    return "Престиж получен!";
  }
  throw new Error("Unknown game action");
}

// Compare-and-swap prevents concurrent callbacks from overwriting each other.
export async function updateGame(db, userId, identity = {}, action = null, actionId = null, now = Math.floor(Date.now() / 1000), nowMs = undefined) {
  if (!db?.prepare || !Number.isSafeInteger(userId) || userId <= 0) throw new Error("Invalid database or user");
  if (action && (typeof actionId !== "string" || !actionId || actionId.length > 256)) throw new Error("Invalid callback id");
  const id = String(userId);
  const initial = await db.batch([
    db.prepare("INSERT INTO bot_users (telegram_user_id) VALUES (?) ON CONFLICT DO NOTHING").bind(id),
    db.prepare("SELECT state_json FROM bot_users WHERE telegram_user_id = ?").bind(id),
  ]);
  let row = initial[1]?.results?.[0];
  for (let attempt = 0; attempt < 16; attempt++) {
    if (!row) throw new Error("User missing");
    const raw = JSON.parse(row.state_json);
    const state = normalize(raw);
    const clock = Math.max(now, state.settledAt);
    settle(state, clock);
    let notice = "";
    if (action && !state.recentActions.includes(actionId) && raw.last_click_id !== actionId) {
      notice = applyAction(state, action, clock, nowMs ?? Date.now());
      state.recentActions.push(actionId);
      state.recentActions = state.recentActions.slice(-128);
    }
    if (typeof identity.username === "string" && /^[A-Za-z0-9_]{5,32}$/.test(identity.username)) state.username = identity.username;
    if (typeof identity.first_name === "string") {
      state.first_name = identity.first_name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 64);
    }
    const next = JSON.stringify(state);
    if (next === row.state_json) return { state, notice };
    const result = await db.prepare(
      "UPDATE bot_users SET state_json = ?, updated_at = unixepoch() WHERE telegram_user_id = ? AND state_json = ?",
    ).bind(next, id, row.state_json).run();
    if (result.meta?.changes === 1) return { state, notice };
    row = await db.prepare("SELECT state_json FROM bot_users WHERE telegram_user_id = ?").bind(id).first();
  }
  throw new Error("Concurrent update; retry callback");
}

export async function getTopUsers(db) {
  const result = await db.prepare(
    `SELECT telegram_user_id,
       CAST(COALESCE(json_extract(state_json, '$.lifetime'), json_extract(state_json, '$.balance'), 0) AS INTEGER) AS score,
       CAST(COALESCE(json_extract(state_json, '$.prestige'), 0) AS INTEGER) AS prestige,
       json_extract(state_json, '$.username') AS username,
       json_extract(state_json, '$.first_name') AS first_name
     FROM bot_users
     WHERE CAST(COALESCE(json_extract(state_json, '$.lifetime'), json_extract(state_json, '$.balance'), 0) AS INTEGER) > 0
     ORDER BY score DESC, telegram_user_id ASC LIMIT 10`,
  ).all();
  return result.results || [];
}
