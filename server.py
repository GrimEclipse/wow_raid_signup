#!/usr/bin/env python3
"""Standalone HTTP server for raid activity sign-ups and team grouping."""
from __future__ import annotations

import json
import mimetypes
import re
import sys
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Tuple
from urllib.parse import parse_qs, urlparse

import raid_signup_store as store

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
HOST = "127.0.0.1"
PORT = 8765


def json_bytes(payload: Any, status: int = HTTPStatus.OK) -> Tuple[int, bytes, str]:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    return status, body, "application/json; charset=utf-8"


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC), **kwargs)

    def log_message(self, format: str, *args) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), format % args))

    def read_json(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            return {}

    def admin_secret(self) -> str:
        return str(self.headers.get("X-Admin-Secret") or "").strip()

    def send_payload(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        code, body, content_type = json_bytes(payload, status)
        self.send_payload(code, body, content_type)

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/api/health":
            return self.send_json({"ok": True})
        if path == "/api/document":
            return self.send_json(store.load_document())
        if path == "/api/bootstrap":
            return self.send_json(store.bootstrap_info())
        if path == "/api/game-data":
            return self.send_file(ROOT / "public" / "game-data.json")
        if path == "/" or path == "":
            self.path = "/index.html"
        return super().do_GET()

    def send_file(self, file_path: Path) -> None:
        if not file_path.is_file():
            return self.send_json({"error": "未找到资源"}, HTTPStatus.NOT_FOUND)
        data = file_path.read_bytes()
        content_type = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
        self.send_payload(HTTPStatus.OK, data, content_type)

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        body = self.read_json()
        try:
            if path == "/api/signups":
                token = str(body.get("token") or self.headers.get("X-Signup-Token") or "")
                return self.send_json(store.upsert_signup(body, signup_token=token or None))
            if path == "/api/admin/login":
                return self.send_json(store.login_admin(self.admin_secret() or str(body.get("secret") or "")))
            if path == "/api/admin/activity-day":
                return self.send_json(store.upsert_activity_day(body, admin_secret=self.admin_secret()))
            if path == "/api/admin/auto-group":
                return self.send_json(store.run_auto_group(admin_secret=self.admin_secret()))
            if path == "/api/admin/rotate-secret":
                return self.send_json(
                    store.rotate_admin_secret(
                        str(body.get("newSecret") or ""),
                        current_secret=self.admin_secret(),
                    )
                )
        except store.AuthError as error:
            return self.send_json({"error": str(error)}, HTTPStatus.FORBIDDEN)
        except ValueError as error:
            return self.send_json({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        return self.send_json({"error": "未知接口"}, HTTPStatus.NOT_FOUND)

    def do_PUT(self) -> None:
        path = urlparse(self.path).path
        body = self.read_json()
        try:
            if path == "/api/admin/campaign":
                return self.send_json(store.save_campaign(body, admin_secret=self.admin_secret()))
        except store.AuthError as error:
            return self.send_json({"error": str(error)}, HTTPStatus.FORBIDDEN)
        except ValueError as error:
            return self.send_json({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        return self.send_json({"error": "未知接口"}, HTTPStatus.NOT_FOUND)

    def do_DELETE(self) -> None:
        path = urlparse(self.path).path
        signup_match = re.fullmatch(r"/api/signups/([A-Za-z0-9_-]+)", path)
        day_match = re.fullmatch(r"/api/admin/activity-day/(\d{4}-\d{2}-\d{2})", path)
        query = parse_qs(urlparse(self.path).query)
        try:
            if signup_match:
                token = (query.get("token") or [""])[0] or self.headers.get("X-Signup-Token") or ""
                return self.send_json(store.delete_signup(signup_match.group(1), signup_token=str(token)))
            if day_match:
                return self.send_json(
                    store.delete_activity_day(day_match.group(1), admin_secret=self.admin_secret())
                )
        except store.AuthError as error:
            return self.send_json({"error": str(error)}, HTTPStatus.FORBIDDEN)
        except ValueError as error:
            return self.send_json({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        return self.send_json({"error": "未知接口"}, HTTPStatus.NOT_FOUND)


def main() -> None:
    with ThreadingHTTPServer((HOST, PORT), Handler) as httpd:
        bootstrap = store.bootstrap_info()
        plain = bootstrap.get("adminSecretPlainOnce")
        print(f"团本签到服务已启动：http://{HOST}:{PORT}/")
        if plain:
            print(f"首次运行管理员密钥（请保存到 .env 的 SIGNUP_ADMIN_SECRET）：{plain}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n已停止。")


if __name__ == "__main__":
    main()