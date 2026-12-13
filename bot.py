"""A minimal Telegram bot using only Python's standard library."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


def load_dotenv() -> None:
    """Load KEY=VALUE pairs from the project's .env file, if present."""
    env_file = Path(__file__).with_name(".env")
    if not env_file.exists():
        return

    for raw_line in env_file.read_text(encoding="utf-8-sig").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip().strip("\"'")
        os.environ.setdefault(key.strip(), value)


load_dotenv()
TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
if not TOKEN:
    raise SystemExit("Не задан TELEGRAM_BOT_TOKEN. Укажите его в файле .env.")

API_BASE = f"https://api.telegram.org/bot{TOKEN}/"


def api_call(method: str, payload: dict[str, Any]) -> Any:
    request = urllib.request.Request(
        API_BASE + method,
        data=urllib.parse.urlencode(payload).encode("utf-8"),
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=40) as response:
            result = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        details = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Telegram API вернул HTTP {error.code}: {details}") from None

    if not result.get("ok"):
        raise RuntimeError(result.get("description", "Неизвестная ошибка Telegram API"))
    return result["result"]


def handle_message(message: dict[str, Any]) -> None:
    text = message.get("text", "").strip()
    if not text.startswith("/"):
        return

    # Strip an optional @botname suffix so commands work in group chats too.
    command = text.split(maxsplit=1)[0].split("@", 1)[0].casefold()
    replies = {
        "/start": "Привет!",
        "/добыть": "Пока не доступно",
    }
    reply = replies.get(command)
    if reply:
        api_call("sendMessage", {"chat_id": message["chat"]["id"], "text": reply})


def main() -> None:
    print("Бот запущен. Для остановки нажмите Ctrl+C.")
    next_update_id: int | None = None

    while True:
        payload: dict[str, Any] = {
            "timeout": 30,
            "allowed_updates": json.dumps(["message"]),
        }
        if next_update_id is not None:
            payload["offset"] = next_update_id

        try:
            updates = api_call("getUpdates", payload)
            for update in updates:
                next_update_id = update["update_id"] + 1
                message = update.get("message")
                if message:
                    handle_message(message)
        except KeyboardInterrupt:
            print("\nБот остановлен.")
            break
        except (urllib.error.URLError, TimeoutError, RuntimeError, json.JSONDecodeError) as error:
            print(f"Ошибка соединения с Telegram: {error}. Повтор через 3 секунды.")
            time.sleep(3)


if __name__ == "__main__":
    main()

