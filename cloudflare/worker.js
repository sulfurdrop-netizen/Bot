import { ITEMS, prestigeGoal, updateGame, getTopUsers } from "./user-store.js";
const MAX_BODY_BYTES = 64 * 1024;
function secretsMatch(received, expected) {
  if (!received || received.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i += 1) {
    difference |= received.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return difference === 0;
}

async function readUpdate(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError("Missing request body");

  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new RangeError("Request body too large");
    }
    chunks.push(value);
  }

  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(body));
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function getCommand(message) {
  if (!message || typeof message.text !== "string") return null;
  return message.text.trim().split(/\s+/, 1)[0].split("@", 1)[0].toLowerCase();
}


function button(text, data) {
  return { text, callback_data: data };
}
const profileKeyboard = { inline_keyboard: [
  [button("🪙 Клик", "click")],
  [button("🛒 Магазин", "shop"), button("🔄 Престиж", "prestige")],
  [button("🏆 Лидеры", "leaders")],
] };
const backKeyboard = { inline_keyboard: [[button("👤 Профиль", "profile")]] };

function profile(state) {
  return "👤 Профиль\n\n🪙 Баланс: " + state.balance +
    "\n🔄 Престиж: " + state.prestige +
    "\n📈 Бонус: +" + state.prestige * 10 + "%" +
    "\n🏅 За всё время: " + state.lifetime +
    "\n🎒 Предметы: " + (state.items.map((key) => ITEMS[key].name).join(", ") || "нет") +
    (state.boostUntil > Math.floor(Date.now()/1000) ? "\n⚡ Усилитель активен" : "") +
    (state.autoUntil > Math.floor(Date.now()/1000) ? "\n🤖 Автокликер активен" : "");
}
function shop(state) {
  const keys = Object.keys(ITEMS);
  return {
    text: "🛒 Магазин\n\n" + keys.map((key) => {
      const item = ITEMS[key];
      const owned = state.items.includes(key);
      return item.name + " — " + item.price + " 🪙\n" + item.description + (owned ? " · куплен" : "");
    }).join("\n\n") + "\n\nБаланс: " + state.balance,
    reply_markup: { inline_keyboard: [
      ...keys.map((key) => [button(ITEMS[key].name + " · " + ITEMS[key].price, "buy:" + key)]),
      [button("👤 Профиль", "profile")],
    ] },
  };
}
function prestigeView(state) {
  if (state.prestige >= 1000) return { text: "Достигнут максимальный престиж.", reply_markup: backKeyboard };
  const goal = prestigeGoal(state.prestige);
  const ready = state.cycle >= goal;
  return {
    text: "🔄 Престиж " + state.prestige + "\n\nЗаработано за цикл: " + state.cycle + " / " + goal +
      "\nСледующий уровень: " + (state.prestige + 1) + " (+" + (state.prestige + 1) * 10 + "%)\n\n" +
      "При престиже баланс, предметы и временные эффекты сбросятся. Общий заработок сохранится.",
    reply_markup: { inline_keyboard: [
      ...(ready ? [[button("✅ Подтвердить престиж", "confirm:" + state.prestige)]] : []),
      [button("Отмена", "cancel")],
    ] },
  };
}
function leaders(users) {
  if (!users.length) return "🏆 Пока никто не заработал монеты.";
  return "🏆 Топ 10 по заработку за всё время\n\n" + users.map((u, i) => {
    const name = u.username ? "@" + u.username : (u.first_name || "Игрок");
    return (i+1) + ". " + name + " — " + u.score + " 🪙 | 🔄 " + u.prestige;
  }).join("\n");
}

async function telegramCall(token, method, payload) {
  if (!token) throw new Error("Missing Telegram bot token");
  const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error("Telegram " + method + " failed: " + response.status);
}

async function restoreClickButton(env, callback, deadline) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
  await wait(deadline - Date.now() - 250);
  if (deadline - Date.now() > 100) {
    try {
      await telegramCall(env.TELEGRAM_BOT_TOKEN, "editMessageReplyMarkup", {
        chat_id: callback.message.chat.id, message_id: callback.message.message_id,
        reply_markup: { inline_keyboard: [[button("⏳ 0,2 с", "cooldown")]] },
      });
    } catch (error) {
      console.error("Could not update cooldown timer", error.message);
    }
  }
  await wait(deadline - Date.now());
  const row = await env.DB.prepare("SELECT state_json FROM bot_users WHERE telegram_user_id = ?")
    .bind(String(callback.from.id)).first();
  const next = row ? JSON.parse(row.state_json).nextClickAt || 0 : 0;
  if (next > Date.now()) await wait(next - Date.now());
  await telegramCall(env.TELEGRAM_BOT_TOKEN, "editMessageReplyMarkup", {
    chat_id: callback.message.chat.id, message_id: callback.message.message_id,
    reply_markup: profileKeyboard,
  });
}

function answerCallbackQuery(context, token, callbackQueryId) {
  if (!token || typeof context?.waitUntil !== "function") return;

  const response = fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackQueryId }),
  })
    .then((result) => result.arrayBuffer())
    .catch(() => undefined);

  context.waitUntil(response);
}

function isPrivateAction(callback) {
  const message = callback?.message;
  return (
    /^(click|cooldown|leaders|profile|shop|prestige|buy:[a-z]+|confirm:[0-9]+|cancel)$/.test(callback?.data || "") &&
    typeof callback.id === "string" &&
    callback.id.length > 0 &&
    Number.isSafeInteger(callback.from?.id) &&
    Number.isSafeInteger(message?.message_id) &&
    Number.isSafeInteger(message?.chat?.id) &&
    message.chat.type === "private" &&
    String(message.chat.id) === String(callback.from.id) &&
    message.from?.is_bot === true
  );
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse({ ok: true });
    }
    if (request.method !== "POST" || url.pathname !== "/webhook") {
      return new Response("Not found", { status: 404 });
    }

    const expected = env.TELEGRAM_WEBHOOK_SECRET || "";
    const received = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
    if (!expected || !secretsMatch(received, expected)) {
      return new Response(null, { status: 403 });
    }

    let update;
    try {
      update = await readUpdate(request);
    } catch (error) {
      return new Response(null, { status: error instanceof RangeError ? 413 : 400 });
    }
    if (!update || typeof update !== "object" || Array.isArray(update)) {
      return new Response(null, { status: 400 });
    }


    const message = update.message;
    if (getCommand(message) === "/start" && message?.chat?.type === "private" &&
        Number.isSafeInteger(message.from?.id)) {
      try {
        const { state } = await updateGame(env.DB, message.from.id, message.from);
        return jsonResponse({ method: "sendMessage", chat_id: message.chat.id,
          text: profile(state), reply_markup: profileKeyboard });
      } catch {
        return new Response(null, { status: 503 });
      }
    }
    const callback = update.callback_query;
    if (isPrivateAction(callback)) {
      answerCallbackQuery(context, env.TELEGRAM_BOT_TOKEN, callback.id);
      try {
        const data = callback.data;
        if (data === "cooldown") return new Response(null, { status: 200 });
        let action = null;
        if (data === "click") action = { type: "click" };
        if (data.startsWith("buy:")) action = { type: "buy", key: data.slice(4) };
        if (data.startsWith("confirm:")) action = { type: "prestige", level: Number(data.slice(8)) };
        const { state, notice } = await updateGame(env.DB, callback.from.id, callback.from, action, callback.id);
        if (data === "click" && state.nextClickAt > Date.now()) {
          await telegramCall(env.TELEGRAM_BOT_TOKEN, "editMessageText", {
            chat_id: callback.message.chat.id, message_id: callback.message.message_id,
            text: profile(state),
            reply_markup: { inline_keyboard: [[button("⏳ 0,5 с", "cooldown")]] },
          });
          context.waitUntil(restoreClickButton(env, callback, state.nextClickAt)
            .catch((error) => console.error("Could not restore click button", error.message)));
          return new Response(null, { status: 200 });
        }
        let view = { text: profile(state), reply_markup: profileKeyboard };
        if (data === "shop" || data.startsWith("buy:")) view = shop(state);
        if (data === "prestige") view = prestigeView(state);
        if (data === "leaders") view = { text: leaders(await getTopUsers(env.DB)), reply_markup: backKeyboard };
        if (notice) view.text = notice + "\n\n" + view.text;
        return jsonResponse({ method: "editMessageText", chat_id: callback.message.chat.id,
          message_id: callback.message.message_id, ...view });
      } catch {
        return new Response(null, { status: 503 });
      }
    }
    const reply = message?.chat?.id && getCommand(message) === "/добыть"
      ? { method: "sendMessage", chat_id: message.chat.id, text: "Открой профиль командой /start." } : null;
    return reply ? jsonResponse(reply) : new Response(null, { status: 200 });
  },
};

