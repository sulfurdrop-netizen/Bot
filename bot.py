"""Run the Telegram bot locally with long polling."""

from __future__ import annotations

import os
import time
import urllib.error
from pathlib import Path
from typing import Any

from bot_core import api_call, handle_message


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


def main() -> None:
    load_dotenv()
    if not os.environ.get("TELEGRAM_BOT_TOKEN", "").strip():
        raise SystemExit("Не задан TELEGRAM_BOT_TOKEN. Укажите его в файле .env.")

    print("Бот запущен. Для остановки нажмите Ctrl+C.")
    next_update_id: int | None = None

    while True:
        payload: dict[str, Any] = {
            "timeout": 30,
            "allowed_updates": '["message"]',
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
        except (urllib.error.URLError, TimeoutError, RuntimeError, ValueError) as error:
            print(f"Ошибка соединения с Telegram: {error}. Повтор через 3 секунды.")
            time.sleep(3)


if __name__ == "__main__":
    main()
