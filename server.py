#!/usr/bin/env python3
"""HTTP service for raid sign-ups. Static resources are served only from public/."""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from http.cookies import CookieError, SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import raid_signup_store as store

PUBLIC = store.ROOT / "public"
COOKIE = "raid_signup_admin"
SESSION_TTL = 12 * 3600
BROWSER_COOKIE = "raid_signup_browser"
BROWSER_TTL = 365 * 24 * 3600


def setting(name):
    env_file = store.ROOT / ".env"
    if name in os.environ:
        return os.environ[name].strip()
    value = ""
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8-sig").splitlines():
            key, _, raw = line.partition("=")
            if key.strip() == name:
                value = raw.strip().strip("'\"")
    return value


def load_admin_secret():
    value = setting("SIGNUP_ADMIN_SECRET")
    if not value or value == "请改成你自己的长密钥":
        value = secrets.token_urlsafe(24)
        with (store.ROOT / ".env").open("a", encoding="utf-8") as file:
            file.write(f"\nSIGNUP_ADMIN_SECRET={value}\n")
        print("已为本机生成管理员密钥，请在项目目录的 .env 中查看。")
    return value


class RaidServer(ThreadingHTTPServer):
    def __init__(self, address, secret, *, local_admin_only=False):
        self.secret = secret.encode("utf-8")
        self.local_admin_only = local_admin_only
        self.sessions = {}
        self.lock = threading.Lock()
        super().__init__(address, Handler)

    def login(self, value):
        if not self.secret or not isinstance(value, str) or not secrets.compare_digest(value.strip().encode("utf-8"), self.secret):
            raise store.AuthError("管理员密钥不正确。")
        session = secrets.token_urlsafe(32)
        now = time.monotonic()
        with self.lock:
            self.sessions = {k: v for k, v in self.sessions.items() if v > now}
            self.sessions[session] = now + SESSION_TTL
        return session


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC), **kwargs)

    def end_headers(self):
        # Revalidate the form, its rules and edition data together after updates.
        path = getattr(self, "path", "").partition("?")[0]
        if path == "/" or path.endswith((".html", ".js", ".css", ".json")):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def admin_allowed(self):
        if not self.server.local_admin_only:
            return True
        return (self.client_address[0] == "127.0.0.1"
                and self.headers.get_all("Host") == [f"127.0.0.1:{self.server.server_port}"]
                and not any(key.lower().startswith(("forwarded", "x-forwarded-", "x-real-ip",
                                                     "cf-connecting-ip", "via")) for key in self.headers))

    def cookie_value(self, name):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except CookieError:
            return ""
        return cookie[name].value if name in cookie else ""

    def browser_token(self):
        value = self.cookie_value(BROWSER_COOKIE)
        return value if re.fullmatch(r"[A-Za-z0-9_-]{43}", value) else secrets.token_urlsafe(32)

    def is_admin(self):
        if not self.admin_allowed():
            return False
        with self.server.lock:
            return self.server.sessions.get(self.cookie_value(COOKIE), 0) > time.monotonic()

    def send_json(self, payload, status=200, session=None, browser=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        if session is not None:
            age = SESSION_TTL if session else 0
            self.send_header("Set-Cookie", f"{COOKIE}={session}; HttpOnly; SameSite=Strict; Path=/api; Max-Age={age}")
        if browser and browser != self.cookie_value(BROWSER_COOKIE):
            secure = "; Secure" if self.headers.get("X-Forwarded-Proto", "").lower() == "https" else ""
            self.send_header("Set-Cookie", f"{BROWSER_COOKIE}={browser}; HttpOnly; SameSite=Strict; "
                                          f"Path=/api; Max-Age={BROWSER_TTL}{secure}")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/api/health":
            return self.send_json({"ok": True})
        if path == "/api/document":
            admin = self.is_admin()
            browser = self.browser_token()
            document = store.load_document(self.headers.get("X-Event-Token", ""), admin=admin, browser=browser)
            return self.send_json({**document, "isAdmin": admin, "adminLoginAllowed": self.admin_allowed()},
                                  browser=browser)
        if path == "/api/game-data":
            return self.send_json(store.GAME)
        if path.startswith("/api/"):
            return self.send_json({"error": "未知接口。"}, 404)
        return super().do_GET()

    def read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 <= length <= 65536:
            raise ValueError("请求体大小无效。")
        if not length:
            return {}
        if self.headers.get_content_type() != "application/json":
            raise ValueError("请求必须使用 JSON 格式。")
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeError, ValueError, RecursionError):
            raise ValueError("无法读取请求数据。") from None
        if not isinstance(payload, dict):
            raise ValueError("请求必须为 JSON 对象。")
        return payload

    def mutate(self):
        url = urlsplit(self.path)
        path = url.path
        origin = self.headers.get("Origin")
        if origin and urlsplit(origin).netloc.lower() != self.headers.get("Host", "").lower():
            raise store.AuthError("请从本网站内操作。")
        token = self.headers.get("X-Signup-Token", "")
        # An administrator previewing an invite acts with that invite's scope.
        link = self.headers.get("X-Event-Token", "")
        access = {"admin": not link and self.is_admin(), "link": link}
        if self.command == "POST":
            body = self.read_json()
            if path in ("/api/admin/login", "/api/admin/logout") and not self.admin_allowed():
                raise store.AuthError("仅限本机管理页面登录。")
            if path == "/api/admin/login":
                session = self.server.login(body.get("secret"))
                return self.send_json({"isAdmin": True, "ok": True}, session=session)
            if path == "/api/admin/logout":
                with self.server.lock:
                    self.server.sessions.pop(self.cookie_value(COOKIE), None)
                return self.send_json({"isAdmin": False, "ok": True}, session="")
            if path == "/api/signups":
                browser = self.browser_token()
                return self.send_json(store.upsert_signup(body, token, browser=browser, **access), browser=browser)
            if path == "/api/admin/guilds":
                if not access["admin"]:
                    raise store.AuthError("只有管理员可以创建工会和修改工会名称。")
                return self.send_json(store.upsert_guild(body))
            if path == "/api/admin/guild-links":
                if not access["admin"]:
                    raise store.AuthError("只有管理员可以获取和重置工会链接。")
                return self.send_json(store.issue_guild_link(body))
            if path == "/api/admin/links":
                if not access["admin"]:
                    raise store.AuthError("只有管理员可以生成和重置链接。")
                return self.send_json(store.issue_link(body))
            if path == "/api/admin/events":
                return self.send_json(store.upsert_event(body, **access))
            if path in ("/api/admin/auto-group", "/api/admin/groups"):
                return self.send_json(store.update_groups(body, automatic=path.endswith("/auto-group"), **access))
        if self.command == "DELETE":
            signup = re.fullmatch(r"/api/signups/([\w-]+)", path)
            if signup:
                event_id = parse_qs(url.query).get("eventId", [""])[0]
                return self.send_json(store.delete_signup(event_id, signup[1], token,
                                                          browser=self.browser_token(), **access))
            event = re.fullmatch(r"/api/admin/events/([\w-]+)", path)
            if event:
                if not access["admin"]:
                    raise store.AuthError("只有管理员可以删除活动。")
                return self.send_json(store.delete_event(event[1]))
        self.send_json({"error": "未知接口。"}, 404)

    def do_POST(self):
        try:
            self.mutate()
        except store.AuthError as error:
            self.send_json({"error": str(error)}, 403)
        except store.NotFound as error:
            self.send_json({"error": str(error)}, 404)
        except store.Conflict as error:
            self.send_json({"error": str(error)}, 409)
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
        except sqlite3.OperationalError:
            self.send_json({"error": "活动数据暂不可写，请稍后重试。"}, 503)

    do_DELETE = do_POST


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    store.initialize()
    local_only = setting("SIGNUP_LOCAL_ADMIN_ONLY") == "1"
    with RaidServer((args.host, args.port), load_admin_secret(), local_admin_only=local_only) as server:
        print(f"团本报名服务已启动 http://{args.host}:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\n已停止。")


if __name__ == "__main__":
    main()
