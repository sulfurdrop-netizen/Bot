"""Telegram API helpers shared by polling and webhook entry points."""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


def api_call(method: str, payload: dict[str, Any]) -> Any:
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        raise RuntimeError("Не задан TELEGRAM_BOT_TOKEN.")

    request = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=urllib.parse.urlencode(payload).encode("utf-8"),
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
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

    command = text.split(maxsplit=1)[0].split("@", 1)[0].casefold()
    replies = {
        "/start": "Привет!",
        "/добыть": "Пока не доступно",
    }
    reply = replies.get(command)
    if reply:
        api_call("sendMessage", {"chat_id": message["chat"]["id"], "text": reply})
