import { getOrCreateUserBalance, incrementUserBalance } from "./user-store.js";

const MAX_BODY_BYTES = 64 * 1024;
const CLICK_CALLBACK_DATA = "click";
const replies = {
  "/start": "Привет!",
  "/добыть": "Пока не доступно",
};
const profileKeyboard = {
  inline_keyboard: [[{ text: "Клик", callback_data: CLICK_CALLBACK_DATA }]],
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

function getProfileText(balance) {
  const lastTwo = balance % 100;
  const lastDigit = balance % 10;
  const unit =
    lastTwo >= 11 && lastTwo <= 14
      ? "монет"
      : lastDigit === 1
        ? "монета"
        : lastDigit >= 2 && lastDigit <= 4
          ? "монеты"
          : "монет";

  return `👤 Профиль

🪙 Баланс: ${balance} ${unit}`;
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

function isPrivateClick(callback) {
  const message = callback?.message;
  return (
    callback?.data === CLICK_CALLBACK_DATA &&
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
        const balance = await getOrCreateUserBalance(env.DB, message.from.id);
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
    if (isPrivateClick(callback)) {
      try {
        const balance = await incrementUserBalance(
          env.DB,
          callback.from.id,
          callback.id,
        );
        answerCallbackQuery(context, env.TELEGRAM_BOT_TOKEN, callback.id);
        return jsonResponse({
          method: "editMessageText",
          chat_id: callback.message.chat.id,
          message_id: callback.message.message_id,
          text: getProfileText(balance),
          reply_markup: profileKeyboard,
        });
      } catch {
        return new Response(null, { status: 503 });
      }
    }

    const reply = getDirectReply(message);
    return reply ? jsonResponse(reply) : new Response(null, { status: 200 });
  },
};
