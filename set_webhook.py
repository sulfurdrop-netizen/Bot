"""Register the Telegram webhook from local .env settings."""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from pathlib import Path


def load_dotenv() -> None:
    env_file = Path(__file__).with_name(".env")
    if not env_file.exists():
        return

    for raw_line in env_file.read_text(encoding="utf-8-sig").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip().strip(chr(34) + chr(39))
        os.environ.setdefault(key.strip(), value)


def main() -> None:
    load_dotenv()
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    webhook_url = os.environ.get("TELEGRAM_WEBHOOK_URL", "").strip()
    secret = os.environ.get("TELEGRAM_WEBHOOK_SECRET", "").strip()

    if not token or not webhook_url or not secret:
        raise SystemExit(
            "Задайте TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_URL и "
            "TELEGRAM_WEBHOOK_SECRET в файле .env."
        )
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,256}", secret):
        raise SystemExit("TELEGRAM_WEBHOOK_SECRET содержит недопустимые символы.")
    if not webhook_url.startswith("https://"):
        raise SystemExit("TELEGRAM_WEBHOOK_URL должен начинаться с https://.")

    request = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/setWebhook",
        data=json.dumps(
            {
                "url": webhook_url,
                "secret_token": secret,
                "allowed_updates": ["message", "callback_query"],
                "max_connections": 1,
            }
        ).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            result = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError):
        raise SystemExit("Не удалось связаться с Telegram для регистрации webhook.") from None

    if not result.get("ok"):
        raise SystemExit(f"Telegram не принял webhook: {result.get('description', 'ошибка')}.")

    print("Webhook зарегистрирован.")


if __name__ == "__main__":
    main()
