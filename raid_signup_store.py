"""SQLite-backed raid activity sign-up and team grouping store."""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import sqlite3
import uuid
from contextlib import closing
from datetime import date, datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from grouping import auto_assign_groups


ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "data" / "signup.db"

ATTENDANCE_STATUSES = {"yes", "late", "no", "unknown"}
ROLE_KEYS = {"tank", "healer", "dps"}
EDITION_KEYS = {"retail", "classic"}


class AuthError(ValueError):
    pass


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _text(value: Any, limit: int = 200) -> str:
    return str(value or "").strip()[:limit]


def _hash_secret(secret: str) -> str:
    digest = hashlib.sha256(secret.encode("utf-8")).hexdigest()
    return digest


def _default_state() -> Dict[str, Any]:
    seed = os.environ.get("SIGNUP_ADMIN_SECRET", "").strip() or secrets.token_urlsafe(16)
    return {
        "schemaVersion": 1,
        "settings": {
            "title": "团本活动签到",
            "defaultEdition": "retail",
            "adminSecretHash": _hash_secret(seed),
            "adminSecretHint": seed[:4] + "…" if len(seed) > 4 else "已生成",
            "adminSecretPlainOnce": seed,
        },
        "campaign": _default_campaign(),
    }


def _default_campaign() -> Dict[str, Any]:
    today = date.today()
    month = today.strftime("%Y-%m")
    return {
        "id": f"c-{month}",
        "month": month,
        "title": f"{today.month} 月活动",
        "activityDays": [],
        "signups": [],
        "grouping": {
            "groupCount": 2,
            "mode": 10,
            "requirements": {
                "perGroup": {"tank": 2, "healer": 2, "dps": 6},
                "mandatoryClasses": [],
            },
            "groups": [],
            "unassigned": [],
            "deficits": [],
        },
    }


def _connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH))
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS signup_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            body TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.commit()
    return conn


def _load_raw() -> Dict[str, Any]:
    with closing(_connect()) as conn:
        row = conn.execute("SELECT body FROM signup_state WHERE id = 1").fetchone()
    if not row:
        state = _default_state()
        _save_raw(state)
        return state
    try:
        return json.loads(row[0])
    except (json.JSONDecodeError, TypeError):
        state = _default_state()
        _save_raw(state)
        return state


def _save_raw(state: Dict[str, Any]) -> None:
    body = json.dumps(state, ensure_ascii=False, separators=(",", ":"))
    with closing(_connect()) as conn:
        conn.execute(
            "INSERT OR REPLACE INTO signup_state(id, body, updated_at) VALUES (1, ?, ?)",
            (body, _now()),
        )
        conn.commit()


def _public_state(state: Dict[str, Any]) -> Dict[str, Any]:
    payload = json.loads(json.dumps(state, ensure_ascii=False))
    settings = payload.get("settings") or {}
    settings.pop("adminSecretHash", None)
    settings.pop("adminSecretPlainOnce", None)
    campaign = payload.get("campaign") or {}
    for signup in campaign.get("signups") or []:
        signup.pop("token", None)
    payload["settings"] = settings
    payload["campaign"] = campaign
    return payload


def verify_admin(secret: str) -> bool:
    state = _load_raw()
    expected = (state.get("settings") or {}).get("adminSecretHash") or ""
    return _hash_secret(_text(secret, 120)) == expected


def login_admin(secret: str) -> Dict[str, Any]:
    if not verify_admin(secret):
        raise AuthError("管理员密钥无效。")
    hint = (_load_raw().get("settings") or {}).get("adminSecretHint") or ""
    return {"ok": True, "adminSecretHint": hint}


def upsert_activity_day(payload: Dict[str, Any], *, admin_secret: str) -> Dict[str, Any]:
    if not verify_admin(admin_secret):
        raise AuthError("管理员密钥无效。")
    day = _text(payload.get("date"), 10)
    if len(day) != 10:
        raise ValueError("请选择有效日期。")
    state = _load_raw()
    campaign = state.setdefault("campaign", _default_campaign())
    days = list(campaign.get("activityDays") or [])
    entry = {
        "date": day,
        "title": _text(payload.get("title"), 120) or "团本活动",
        "startTime": _text(payload.get("startTime"), 20) or "19:30",
        "notes": _text(payload.get("notes"), 500),
    }
    replaced = False
    for index, row in enumerate(days):
        if row.get("date") == day:
            days[index] = entry
            replaced = True
            break
    if not replaced:
        days.append(entry)
    campaign["activityDays"] = _normalise_activity_days(days)
    campaign["month"] = day[:7]
    _save_raw(state)
    return load_document()


def delete_activity_day(day: str, *, admin_secret: str) -> Dict[str, Any]:
    if not verify_admin(admin_secret):
        raise AuthError("管理员密钥无效。")
    target = _text(day, 10)
    state = _load_raw()
    campaign = state.setdefault("campaign", _default_campaign())
    campaign["activityDays"] = [
        row for row in (campaign.get("activityDays") or []) if row.get("date") != target
    ]
    _save_raw(state)
    return load_document()


def load_document() -> Dict[str, Any]:
    return _public_state(_load_raw())


def bootstrap_info() -> Dict[str, Any]:
    state = _load_raw()
    settings = state.get("settings") or {}
    hint = settings.get("adminSecretHint")
    plain = settings.pop("adminSecretPlainOnce", None)
    _save_raw(state)
    return {
        "adminConfigured": bool(settings.get("adminSecretHash")),
        "adminSecretHint": hint,
        "adminSecretPlainOnce": plain,
    }


def _normalise_activity_days(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    result = []
    seen = set()
    for raw in rows or []:
        day = _text(raw.get("date"), 10)
        if len(day) != 10 or day in seen:
            continue
        seen.add(day)
        result.append(
            {
                "date": day,
                "title": _text(raw.get("title"), 120),
                "startTime": _text(raw.get("startTime"), 20),
                "notes": _text(raw.get("notes"), 500),
            }
        )
    result.sort(key=lambda item: item["date"])
    return result


def _normalise_signup_days(raw_days: Dict[str, Any]) -> Dict[str, Any]:
    result: Dict[str, Any] = {}
    for key, value in (raw_days or {}).items():
        day = _text(key, 10)
        if len(day) != 10:
            continue
        status = _text((value or {}).get("status"), 20).lower() or "unknown"
        if status not in ATTENDANCE_STATUSES:
            status = "unknown"
        result[day] = {
            "status": status,
            "note": _text((value or {}).get("note"), 300),
        }
    return result


def save_campaign(payload: Dict[str, Any], *, admin_secret: str) -> Dict[str, Any]:
    if not verify_admin(admin_secret):
        raise AuthError("管理员密钥无效。")
    state = _load_raw()
    campaign = state.setdefault("campaign", _default_campaign())
    grouping_only = set(payload.keys()) == {"grouping"}
    if payload.get("month"):
        campaign["month"] = _text(payload["month"], 7)
    if payload.get("title"):
        campaign["title"] = _text(payload["title"], 120)
    if "activityDays" in payload:
        campaign["activityDays"] = _normalise_activity_days(payload.get("activityDays") or [])
    if "grouping" in payload:
        grouping = campaign.setdefault("grouping", {})
        incoming = payload.get("grouping") or {}
        if grouping_only:
            grouping["groups"] = incoming.get("groups") or grouping.get("groups") or []
            grouping["unassigned"] = incoming.get("unassigned") or grouping.get("unassigned") or []
            grouping["deficits"] = incoming.get("deficits") or grouping.get("deficits") or []
            _save_raw(state)
            return load_document()
        if incoming.get("groupCount") is not None:
            grouping["groupCount"] = max(1, min(8, int(incoming.get("groupCount") or 1)))
        if incoming.get("mode") in {10, 20}:
            grouping["mode"] = int(incoming["mode"])
        req = grouping.setdefault("requirements", {})
        per = (incoming.get("requirements") or {}).get("perGroup") or {}
        for role in ("tank", "healer", "dps"):
            if per.get(role) is not None:
                req.setdefault("perGroup", {})[role] = max(0, min(30, int(per.get(role) or 0)))
        if "mandatoryClasses" in (incoming.get("requirements") or {}):
            req["mandatoryClasses"] = [
                _text(item, 40).lower()
                for item in (incoming.get("requirements") or {}).get("mandatoryClasses") or []
                if _text(item, 40)
            ]
        if incoming.get("groups") is not None:
            grouping["groups"] = incoming.get("groups") or []
            grouping["unassigned"] = incoming.get("unassigned") or []
            grouping["deficits"] = incoming.get("deficits") or []
    _save_raw(state)
    return load_document()


def upsert_signup(payload: Dict[str, Any], *, signup_token: Optional[str] = None) -> Dict[str, Any]:
    state = _load_raw()
    campaign = state.setdefault("campaign", _default_campaign())
    signups: List[Dict[str, Any]] = campaign.setdefault("signups", [])
    signup_id = _text(payload.get("id"), 80)
    existing = next((row for row in signups if row.get("id") == signup_id), None)
    if existing:
        token = _text(signup_token or payload.get("token"), 80)
        if token != existing.get("token"):
            raise AuthError("无法修改这条报名：口令不匹配。请使用当初报名时下发的编辑口令。")

    name = _text(payload.get("name"), 40)
    class_key = _text(payload.get("classKey"), 40).lower()
    role = _text(payload.get("role"), 20).lower()
    edition = _text(payload.get("edition"), 20).lower() or "retail"
    if not name:
        raise ValueError("请填写角色名或昵称。")
    if role not in ROLE_KEYS:
        raise ValueError("职责必须是坦克、治疗或输出。")
    if edition not in EDITION_KEYS:
        edition = "retail"

    entry = existing or {
        "id": signup_id or uuid.uuid4().hex[:12],
        "token": secrets.token_urlsafe(18),
        "createdAt": _now(),
    }
    entry.update(
        {
            "name": name,
            "classKey": class_key,
            "role": role,
            "edition": edition,
            "days": _normalise_signup_days(payload.get("days") or {}),
            "updatedAt": _now(),
        }
    )
    if not existing:
        signups.append(entry)
    _save_raw(state)
    return {
        "signup": {
            "id": entry["id"],
            "token": entry["token"],
            "name": entry["name"],
            "classKey": entry["classKey"],
            "role": entry["role"],
            "edition": entry["edition"],
            "days": entry["days"],
        }
    }


def delete_signup(signup_id: str, *, signup_token: str) -> Dict[str, Any]:
    state = _load_raw()
    campaign = state.setdefault("campaign", _default_campaign())
    signups: List[Dict[str, Any]] = campaign.setdefault("signups", [])
    target = next((row for row in signups if row.get("id") == signup_id), None)
    if not target:
        raise ValueError("报名记录不存在。")
    if _text(signup_token, 80) != target.get("token"):
        raise AuthError("编辑口令不正确。")
    campaign["signups"] = [row for row in signups if row.get("id") != signup_id]
    _save_raw(state)
    return {"ok": True}


def run_auto_group(*, admin_secret: str) -> Dict[str, Any]:
    if not verify_admin(admin_secret):
        raise AuthError("管理员密钥无效。")
    state = _load_raw()
    campaign = state.setdefault("campaign", _default_campaign())
    grouping = campaign.setdefault("grouping", {})
    requirements = grouping.get("requirements") or {}
    mode = int(grouping.get("mode") or 10)
    if mode == 20:
        requirements = {
            **requirements,
            "perGroup": {"tank": 2, "healer": 4, "dps": 14},
        }
    dates = {row["date"] for row in campaign.get("activityDays") or [] if row.get("date")}
    result = auto_assign_groups(
        signups=campaign.get("signups") or [],
        group_count=int(grouping.get("groupCount") or 2),
        requirement=requirements,
        activity_dates=dates,
    )
    grouping["groups"] = result["groups"]
    grouping["unassigned"] = result["unassigned"]
    grouping["deficits"] = result["deficits"]
    _save_raw(state)
    return load_document()


def rotate_admin_secret(new_secret: str, *, current_secret: str) -> Dict[str, Any]:
    if not verify_admin(current_secret):
        raise AuthError("当前管理员密钥无效。")
    secret = _text(new_secret, 120)
    if len(secret) < 8:
        raise ValueError("新密钥至少 8 位。")
    state = _load_raw()
    state.setdefault("settings", {})["adminSecretHash"] = _hash_secret(secret)
    state["settings"]["adminSecretHint"] = secret[:4] + "…"
    _save_raw(state)
    return {"ok": True, "adminSecretHint": state["settings"]["adminSecretHint"]}