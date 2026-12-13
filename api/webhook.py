"""Vercel HTTP endpoint for Telegram webhook updates."""

from __future__ import annotations

import hmac
import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bot_core import handle_message  # noqa: E402

MAX_BODY_BYTES = 1_000_000


class handler(BaseHTTPRequestHandler):
    def _reply(self, status: int, payload: dict[str, object]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        self._reply(200, {"ok": True})

    def do_POST(self) -> None:
        expected_secret = os.environ.get("TELEGRAM_WEBHOOK_SECRET", "")
        if not expected_secret:
            self._reply(503, {"ok": False})
            return

        received_secret = self.headers.get("X-Telegram-Bot-Api-Secret-Token", "")
        if not hmac.compare_digest(received_secret, expected_secret):
            self._reply(403, {"ok": False})
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._reply(400, {"ok": False})
            return

        if content_length <= 0 or content_length > MAX_BODY_BYTES:
            self._reply(413, {"ok": False})
            return

        try:
            update = json.loads(self.rfile.read(content_length))
        except (json.JSONDecodeError, UnicodeDecodeError):
            self._reply(400, {"ok": False})
            return

        if not isinstance(update, dict):
            self._reply(400, {"ok": False})
            return

        try:
            message = update.get("message")
            if isinstance(message, dict):
                handle_message(message)
        except Exception as error:
            print(f"Failed to process Telegram update: {error}")
            self._reply(500, {"ok": False})
            return

        self._reply(200, {"ok": True})
