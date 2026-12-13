import {
  getOrCreateUserBalance,
  getTopUsers,
  incrementUserBalance,
} from "./user-store.js";

const MAX_BODY_BYTES = 64 * 1024;
const CLICK_CALLBACK_DATA = "click";
const LEADERS_CALLBACK_DATA = "leaders";
const PROFILE_CALLBACK_DATA = "profile";
const replies = {
  "/start": "Привет!",
  "/добыть": "Пока не доступно",
};
const profileKeyboard = {
  inline_keyboard: [
    [{ text: "Клик", callback_data: CLICK_CALLBACK_DATA }],
    [{ text: "Лидеры", callback_data: LEADERS_CALLBACK_DATA }],
  ],
};
const leaderboardKeyboard = {
  inline_keyboard: [[{ text: "Профиль", callback_data: PROFILE_CALLBACK_DATA }]],
};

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

function getDirectReply(message) {
  if (!message?.chat?.id) return null;
  const text = replies[getCommand(message)];
  if (!text) return null;
  return { method: "sendMessage", chat_id: message.chat.id, text };
}

function getCoinUnit(balance) {
  const lastTwo = balance % 100;
  const lastDigit = balance % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return "монет";
  if (lastDigit === 1) return "монета";
  if (lastDigit >= 2 && lastDigit <= 4) return "монеты";
  return "монет";
}

function getProfileText(balance) {
  return `👤 Профиль

🪙 Баланс: ${balance} ${getCoinUnit(balance)}`;
}

function getLeadersText(users) {
  if (users.length === 0) {
    return "🏆 Топ игроков\n\nПока никто не заработал монеты.";
  }

  const rows = users.map((user, index) => {
    const name = user.username
      ? `@${user.username}`
      : user.firstName || "Ник не указан";
    return `${index + 1}. ${name} — ${user.balance} ${getCoinUnit(user.balance)}`;
  });

  return `🏆 Топ 10 игроков по балансу

${rows.join("\n")}`;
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
    [CLICK_CALLBACK_DATA, LEADERS_CALLBACK_DATA, PROFILE_CALLBACK_DATA].includes(callback?.data) &&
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
    if (
      getCommand(message) === "/start" &&
      message?.chat?.type === "private" &&
      Number.isSafeInteger(message?.from?.id)
    ) {
      try {
        const balance = await getOrCreateUserBalance(
          env.DB,
          message.from.id,
          message.from.username,
          message.from.first_name,
        );
        return jsonResponse({
          method: "sendMessage",
          chat_id: message.chat.id,
          text: getProfileText(balance),
          reply_markup: profileKeyboard,
        });
      } catch {
        return new Response(null, { status: 503 });
      }
    }

    const callback = update.callback_query;
    if (isPrivateAction(callback)) {
      try {
        let text;
        let replyMarkup;

        if (callback.data === CLICK_CALLBACK_DATA) {
          const balance = await incrementUserBalance(
            env.DB,
            callback.from.id,
            callback.id,
            callback.from.username,
            callback.from.first_name,
          );
          text = getProfileText(balance);
          replyMarkup = profileKeyboard;
        } else if (callback.data === LEADERS_CALLBACK_DATA) {
          await getOrCreateUserBalance(
            env.DB,
            callback.from.id,
            callback.from.username,
            callback.from.first_name,
          );
          const users = await getTopUsers(env.DB);
          text = getLeadersText(users);
          replyMarkup = leaderboardKeyboard;
        } else {
          const balance = await getOrCreateUserBalance(
            env.DB,
            callback.from.id,
            callback.from.username,
            callback.from.first_name,
          );
          text = getProfileText(balance);
          replyMarkup = profileKeyboard;
        }

        answerCallbackQuery(context, env.TELEGRAM_BOT_TOKEN, callback.id);
        return jsonResponse({
          method: "editMessageText",
          chat_id: callback.message.chat.id,
          message_id: callback.message.message_id,
          text,
          reply_markup: replyMarkup,
        });
      } catch {
        return new Response(null, { status: 503 });
      }
    }

    const reply = getDirectReply(message);
    return reply ? jsonResponse(reply) : new Response(null, { status: 200 });
  },
};
