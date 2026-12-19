import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { updateGame, getTopUsers, prestigeGoal } from "../cloudflare/user-store.js";
import worker from "../cloudflare/worker.js";

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE bot_users (telegram_user_id TEXT PRIMARY KEY, state_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER DEFAULT 0, updated_at INTEGER DEFAULT 0)");
  return {
    sqlite,
    async batch(statements) {
      const results = [];
      for (const statement of statements) results.push(await statement.execute());
      return results;
    },
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...args) { params = args; return statement; },
        async execute() {
          return sql.startsWith("SELECT") ? { results: sqlite.prepare(sql).all(...params) } : { meta: sqlite.prepare(sql).run(...params) };
        },
        async run() { return { meta: sqlite.prepare(sql).run(...params) }; },
        async first() { return sqlite.prepare(sql).get(...params) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...params) }; },
      };
      return statement;
    },
  };
}
function seed(db, id, state) {
  db.sqlite.prepare("INSERT INTO bot_users (telegram_user_id, state_json) VALUES (?, ?)").run(String(id), JSON.stringify(state));
}

test("legacy balance, purchases and duplicate clicks", async () => {
  const db = database();
  seed(db, 1, { balance: 150 });
  let result = await updateGame(db, 1, {}, { type: "buy", key: "charm" }, "buy1", 100);
  assert.equal(result.state.balance, 50);
  assert.equal(result.state.lifetime, 150);
  result = await updateGame(db, 1, {}, { type: "click" }, "click1", 101);
  assert.equal(result.state.balance, 52);
  result = await updateGame(db, 1, {}, { type: "click" }, "click1", 101);
  assert.equal(result.state.balance, 52);
  result = await updateGame(db, 1, {}, { type: "buy", key: "glove" }, "buy2", 101);
  assert.equal(result.state.balance, 52);
});

test("prestige resets cycle only and stale confirmation cannot reset again", async () => {
  const db = database();
  seed(db, 1, { balance: 100000, items: ["charm"] });
  let result = await updateGame(db, 1, {}, { type: "prestige", level: 0 }, "p1", 100);
  assert.equal(result.state.prestige, 1);
  assert.equal(result.state.balance, 0);
  assert.equal(result.state.lifetime, 100000);
  assert.deepEqual(result.state.items, []);
  result = await updateGame(db, 1, {}, { type: "prestige", level: 0 }, "p2", 101);
  assert.equal(result.state.prestige, 1);
  assert.equal(prestigeGoal(1), 250000);
  assert.equal((await getTopUsers(db))[0].prestige, 1);
});

test("timed earnings settle once and respect boost expiration", async () => {
  const db = database();
  seed(db, 1, { balance: 0, lifetime: 100, cycle: 0, settledAt: 100, autoUntil: 130, boostUntil: 110 });
  let result = await updateGame(db, 1, {}, null, null, 150);
  assert.equal(result.state.balance, 40);
  result = await updateGame(db, 1, {}, null, null, 150);
  assert.equal(result.state.balance, 40);
});

test("webhook rejects missing secret and opens profile", async () => {
  const env = { DB: database(), TELEGRAM_WEBHOOK_SECRET: "secret" };
  const update = { message: { text: "/start", chat: { id: 1, type: "private" }, from: { id: 1 } } };
  const request = (secret) => new Request("https://example.test/webhook", {
    method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": secret }, body: JSON.stringify(update),
  });
  assert.equal((await worker.fetch(request("wrong"), env, {})).status, 403);
  const response = await worker.fetch(request("secret"), env, {});
  assert.equal(response.status, 200);
  assert.match((await response.json()).text, /Профиль/);
});


test("click cooldown is enforced at 500 ms", async () => {
  const db = database();
  let r = await updateGame(db, 1, {}, { type: "click" }, "a", 100, 100000);
  assert.equal(r.state.balance, 1);
  r = await updateGame(db, 1, {}, { type: "click" }, "b", 100, 100499);
  assert.equal(r.state.balance, 1);
  r = await updateGame(db, 1, {}, { type: "click" }, "c", 100, 100500);
  assert.equal(r.state.balance, 2);
});

test("click shows cooldown then restores the keyboard", async () => {
  const db = database();
  const calls = [];
  const tasks = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ method: String(url).split("/").at(-1), body: JSON.parse(options.body) });
    return Response.json({ ok: true });
  };
  try {
    const callback = {
      id: "click-query-1", data: "click", from: { id: 1 },
      message: { message_id: 2, chat: { id: 1, type: "private" }, from: { is_bot: true } },
    };
    const request = new Request("https://example.test/webhook", {
      method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "secret" },
      body: JSON.stringify({ callback_query: callback }),
    });
    const response = await worker.fetch(request, {
      DB: db, TELEGRAM_WEBHOOK_SECRET: "secret", TELEGRAM_BOT_TOKEN: "test",
    }, { waitUntil(task) { tasks.push(task); } });
    assert.equal(response.status, 200);
    const edit = await response.json();
    assert.equal(edit.method, "editMessageText");
    assert.equal(edit.reply_markup.inline_keyboard[0][0].callback_data, "cooldown");
    await Promise.all(tasks);
    assert.ok(calls.some((call) => call.method === "editMessageReplyMarkup" &&
      call.body.reply_markup.inline_keyboard[0][0].callback_data === "click"));
  } finally {
    globalThis.fetch = previousFetch;
  }
});
