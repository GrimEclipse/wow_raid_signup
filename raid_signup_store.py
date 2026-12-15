"""One SQLite document per raid. Mutations lock before reading the current roster."""
from __future__ import annotations

import hashlib
import json
import re
import secrets
import sqlite3
from contextlib import closing, contextmanager
from datetime import date
from pathlib import Path

from grouping import auto_assign_groups, manual_assign_groups

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "data" / "signup.db"
GAME = json.loads((ROOT / "public" / "game-data.json").read_text(encoding="utf-8-sig"))


class AuthError(ValueError):
    pass


class NotFound(ValueError):
    pass


class Conflict(ValueError):
    pass


def _text(value, limit):
    if not isinstance(value, str) or len(value.strip()) > limit:
        raise ValueError(f"请填写不超过 {limit} 字的文本。")
    return value.strip()


def _digest(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _integer(value, lower, upper):
    if type(value) is not int or not lower <= value <= upper:
        raise ValueError(f"数量必须是 {lower} 到 {upper} 之间的整数。")
    return value


def _rules(incoming, edition, previous=None):
    """Validate user choices. Never accept derived membership or deficits."""
    if not isinstance(incoming, dict):
        raise ValueError("请检查分团配置。")
    previous = previous or {}
    count = _integer(incoming.get("groupCount", previous.get("groupCount", 1)), 1, 8)
    prior = previous.get("requirements", {})
    # Retail capacity follows the saved composition, even for older clients sending mode.
    mode = None
    if edition == "classic":
        old_mode = previous.get("mode")
        mode = incoming.get("mode", old_mode if old_mode in (10, 20) else 10)
        if type(mode) is not int or mode not in (10, 20):
            raise ValueError("无限服团型应为 10 人或 20 人。")
    defaults = {"tank": 2, "healer": 2, "dps": 6} if mode == 10 else {"tank": 2, "healer": 4, "dps": 14}
    req = incoming.get("requirements", {})
    if not isinstance(req, dict):
        raise ValueError("请检查各团需求。")
    if mode is None or mode == previous.get("mode"):
        defaults = prior.get("perGroup", defaults)
    per = req.get("perGroup", defaults)
    if not isinstance(per, dict):
        raise ValueError("请填写坦克、治疗和输出数量。")
    per = {role: _integer(per.get(role), 0, mode or 30) for role in ("tank", "healer", "dps")}
    if mode is None:
        mode = sum(per.values())
        if not 1 <= mode <= 30:
            raise ValueError("每团坦克、治疗和输出合计应为 1 到 30 人。")
    elif sum(per.values()) != mode:
        raise ValueError(f"坦克、治疗和输出数量合计应为 {mode} 人。")
    classes = req.get("mandatoryClasses", prior.get("mandatoryClasses", []))
    if not isinstance(classes, list):
        raise ValueError("请提供每团必备职业列表。")
    if len(classes) > mode:
        raise ValueError("必备职业的人数不能超过每团总人数。")
    allowed = GAME["editions"][edition]["classKeys"]
    # Each entry is one seat, either a fixed class or a list of alternatives.
    for entry in classes:
        options = entry if isinstance(entry, list) else [entry]
        if isinstance(entry, list) and not 2 <= len(options) <= len(allowed):
            raise ValueError(f"每个任选组应包含 2 到 {len(allowed)} 种职业。")
        if any(key not in allowed for key in options):
            raise ValueError("请选择当前版本可用的职业。")
        if len(set(options)) != len(options):
            raise ValueError("同一任选组内不能重复选择职业。")
    return {"mode": mode, "groupCount": count,
            "requirements": {"perGroup": per, "mandatoryClasses": classes}}


def _empty_board():
    return {"groups": [], "unassigned": [], "deficits": []}


def _read_event(raw):
    """Upgrade old JSON when read. Preserve the original roster, rules and links."""
    event = json.loads(raw)
    if event["edition"] == "retail" and "difficulty" not in event:
        title = event["title"]
        event["difficulty"] = "mythic" if "史诗" in title else "heroic" if "英雄" in title else "normal"
        board = event["grouping"]
        for i, group in enumerate(board["groups"], 1):
            group["name"] = f"第 {i} 团"
        names = {group["id"]: group["name"] for group in board["groups"]}
        for deficit in board["deficits"]:
            deficit["groupName"] = names[deficit["groupId"]]
    return event


def _legacy_events(campaign):
    """Import the old date-based campaign once, leaving its SQLite row intact."""
    for day in campaign.get("activityDays", []):
        signups = []
        for old in campaign.get("signups", []):
            attendance = old.get("days", {}).get(day["date"], {})
            if attendance.get("status") not in ("yes", "late", "no"):
                continue
            signups.append({
                "id": old["id"], "name": old["name"], "classKey": old["classKey"],
                "role": old["role"], "status": attendance["status"],
                "note": attendance.get("note", ""), "tokenHash": _digest(old.get("token") or secrets.token_urlsafe()),
            })
        yield {**day, "id": secrets.token_urlsafe(12), "open": True, "edition": "retail",
               "signups": signups, "grouping": {**_rules({}, "retail"), **_empty_board()}}


def initialize():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(DB_PATH)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='events'").fetchone():
            return
        db.execute("CREATE TABLE events (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='signup_state'").fetchone():
            row = db.execute("SELECT body FROM signup_state WHERE id=1").fetchone()
            if row:
                for event in _legacy_events(json.loads(row[0]).get("campaign", {})):
                    _save(db, event)


def _save(db, event):
    db.execute("INSERT INTO events(id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
               (event["id"], json.dumps(event, ensure_ascii=False, separators=(",", ":"))))


def _event(db, event_id):
    if isinstance(event_id, str) and event_id:
        row = db.execute("SELECT body FROM events WHERE id=?", (event_id,)).fetchone()
        if row:
            return _read_event(row[0])
    raise NotFound("该活动已删除或链接无效。")


@contextmanager
def _edit(event_id, *, create=False, signup=False):
    with closing(sqlite3.connect(DB_PATH, timeout=10)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        event = {"id": secrets.token_urlsafe(12), "signups": []} if create else _event(db, event_id)
        if signup and not event["open"]:
            raise Conflict("这场活动已关闭报名，无法新增或修改。")
        yield event
        _save(db, event)


def _public(event):
    fields = ("id", "date", "startTime", "title", "notes", "open", "edition", "difficulty", "grouping")
    return {**{key: event.get(key) for key in fields},
            "signups": [_public_signup(row) for row in event["signups"]]}


def _public_signup(row):
    fields = ("id", "name", "classKey", "specKey", "role", "status", "note")
    public = {key: row.get(key, "") for key in fields}
    public["altSpecKeys"] = row.get("altSpecKeys", [])
    return public


def issue_link(payload):
    kind = payload.get("kind")
    rotate = payload.get("rotate", False)
    if kind not in ("signup", "edit") or not isinstance(rotate, bool):
        raise ValueError("请选择报名链接或协作编辑链接。")
    with _edit(payload.get("eventId")) as event:
        links = event.setdefault("links", {})
        if rotate or not links.get(kind):
            links[kind] = secrets.token_urlsafe(32)
    return {"token": links[kind]}


def _permission(event, link):
    # Check against this event inside the write transaction, including after rotation.
    if link and link.isascii():
        for kind, key in event.get("links", {}).items():
            if secrets.compare_digest(link, key):
                return kind
    return None


def load_document(link=""):
    access = None
    events = []
    with closing(sqlite3.connect(DB_PATH)) as db:
        for row in db.execute("SELECT body FROM events ORDER BY rowid"):
            event = _read_event(row[0])
            kind = _permission(event, link)
            if kind:
                access = {"eventId": event["id"], "kind": kind}
            events.append(_public(event))
    return {"events": sorted(events, key=lambda event: (event["date"], event["startTime"])),
            "access": access, "supportsAltSpecs": True}


def _valid_spec(edition, cls, spec_key, role):
    return any(spec["key"] == spec_key and spec["role"] == role
               for spec in GAME["editions"][edition]["specs"].get(cls, []))


def _alternate_specs(edition, cls, primary):
    return {spec["key"] for spec in GAME["editions"][edition]["specs"].get(cls, [])
            if spec["key"] != primary}


def _signup_alternates(payload, previous, edition, cls, primary):
    allowed = _alternate_specs(edition, cls, primary)
    if "altSpecKeys" not in payload:
        # Older clients omit this field. Only an explicit [] clears compatible choices.
        if previous and previous["classKey"] == cls:
            return [key for key in previous.get("altSpecKeys", []) if key in allowed]
        return []
    keys = payload["altSpecKeys"]
    if not isinstance(keys, list) or any(not isinstance(k, str) or k not in allowed for k in keys):
        raise ValueError("副天赋只能选择当前版本该职业的其他专精。")
    if len(keys) != len(set(keys)):
        raise ValueError("副天赋不能重复选择。")
    return keys


def upsert_event(payload, *, admin=False, link=""):
    event_id = payload.get("id")
    if not admin and (not event_id or "open" in payload):
        raise AuthError("只有管理员可以创建活动和开关报名。")
    with _edit(event_id, create=event_id in (None, "")) as event:
        if not admin and _permission(event, link) != "edit":
            raise AuthError("请使用管理员提供的本场编辑链接。")
        day = _text(payload.get("date", event.get("date", "")), 10)
        try:
            date.fromisoformat(day)
        except ValueError:
            raise ValueError("请选择有效日期。") from None
        start = _text(payload.get("startTime", event.get("startTime", "19:30")), 5)
        if not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", start):
            raise ValueError("请填写有效的开团时间。")
        title = _text(payload.get("title", event.get("title", "")), 120)
        if not title:
            raise ValueError("请填写活动标题。")
        edition = _text(payload.get("edition", event.get("edition", "retail")), 20)
        if edition not in GAME["editions"]:
            raise ValueError("请选择游戏版本。")
        if edition == "retail":
            difficulty = payload.get("difficulty", event.get("difficulty", "normal"))
            if difficulty not in ("normal", "heroic", "mythic"):
                raise ValueError("请选择普通、英雄或史诗难度。")
            event["difficulty"] = difficulty
        else:
            event.pop("difficulty", None)
        if edition != event.get("edition"):
            for row in event["signups"]:
                cls = row["classKey"]
                if cls not in GAME["editions"][edition]["classKeys"] or (
                        row.get("specKey") and not _valid_spec(edition, cls, row["specKey"], row["role"])):
                    raise Conflict("报名名单里有该版本不支持的职业或专精，请先调整报名。")
                if not _alternate_specs(edition, cls, row.get("specKey")).issuperset(row.get("altSpecKeys", [])):
                    raise Conflict("报名名单里有该版本不支持的副天赋，请先调整报名。")
        opened = payload.get("open", event.get("open", True))
        if not isinstance(opened, bool):
            raise ValueError("请指定报名状态。")
        prior = event.get("grouping", {})
        rules = _rules(payload.get("grouping", {}), edition, prior)
        if any(prior.get(k) != v for k, v in rules.items()):
            event["grouping"] = {**rules, **_empty_board()}
            if prior.get("groups"):
                _retain_assignments(event, prior)
        event.update(date=day, startTime=start, title=title, edition=edition, open=opened,
                     notes=_text(payload.get("notes", event.get("notes", "")), 500))
    return {"event": _public(event)}


def delete_event(event_id):
    with closing(sqlite3.connect(DB_PATH)) as db, db:
        if not db.execute("DELETE FROM events WHERE id=?", (event_id,)).rowcount:
            raise NotFound("活动不存在。")
    return {"ok": True}


def _editable(event, signup_id, token, manager):
    row = next((s for s in event["signups"] if s["id"] == signup_id), None)
    if not row:
        raise NotFound("报名记录已不存在。")
    if not manager and (not token or not secrets.compare_digest(_digest(token), row["tokenHash"])):
        raise AuthError("请使用原报名浏览器编辑自己的记录。")
    return row


def _board_args(event):
    board = event["grouping"]
    return {"signups": _public(event)["signups"], "group_count": board["groupCount"],
            "requirement": board["requirements"]}


def _apply_manual(event, groups, *, strict=True, reserve_ids=(), prior=None):
    """Keep the bench order separate from signup priority and refresh its member data."""
    board = event["grouping"]
    result = manual_assign_groups(**_board_args(event), groups=groups, strict=strict)
    remaining = {row["signupId"]: row for row in result["unassigned"]}
    ordered = []
    for sid in reserve_ids:
        if not isinstance(sid, str) or sid not in remaining:
            raise ValueError("候补成员重复、已分团或不再可用，请刷新后重试。")
        ordered.append(remaining.pop(sid))
    # Preserve members absent from a stale drag snapshot, including new signups.
    for row in (prior or board)["unassigned"]:
        if row["signupId"] in remaining:
            ordered.append(remaining.pop(row["signupId"]))
    result["unassigned"] = ordered + list(remaining.values())
    board.update(result)


def _retain_assignments(event, prior):
    """Keep manual placements. Removed teams and overflow return to the bench."""
    board = event["grouping"]
    prior_groups = prior["groups"]
    groups = []
    for i in range(board["groupCount"]):
        rows = prior_groups[i]["assignments"] if i < len(prior_groups) else []
        groups.append({"id": f"g{i + 1}", "assignments": rows[:board["mode"]]})
    _apply_manual(event, groups, strict=False, prior=prior)


def _refresh_board(event):
    board = event["grouping"]
    if board["groups"]:
        _apply_manual(event, board["groups"], strict=False)


def upsert_signup(payload, token="", *, admin=False, link=""):
    with _edit(payload.get("eventId"), signup=True) as event:
        signup_id = payload.get("id")
        access = _permission(event, link)
        if not signup_id and not admin and not access:
            raise AuthError("请使用管理员提供的本场报名链接。")
        row = _editable(event, signup_id, token, admin or access == "edit") if signup_id else None
        name = _text(payload.get("name", ""), 40)
        if not name:
            raise ValueError("请填写角色名。")
        if any(other is not row and other["name"].casefold() == name.casefold()
               for other in event["signups"]):
            raise Conflict("这个角色已报名，请直接编辑原记录或补充服务器名。")
        cls = _text(payload.get("classKey", ""), 40)
        if cls not in GAME["editions"][event["edition"]]["classKeys"]:
            raise ValueError("请选择当前版本可用的职业。")
        role = _text(payload.get("role", ""), 20)
        spec = _text(payload.get("specKey", ""), 50)
        if not _valid_spec(event["edition"], cls, spec, role):
            raise ValueError("请先选择职业，再选择与职责相符的专精。")
        alternates = _signup_alternates(payload, row, event["edition"], cls, spec)
        status = payload.get("status")
        if status not in ("yes", "late", "no"):
            raise ValueError("请选择出席状态。")
        note = _text(payload.get("note", ""), 300)
        if status == "late" and not note:
            raise ValueError("请填写预计到达时间或迟到说明。")
        if row is None:
            token = secrets.token_urlsafe(24)
            row = {"id": secrets.token_urlsafe(12), "tokenHash": _digest(token)}
            event["signups"].append(row)
        row.update(name=name, classKey=cls, specKey=spec, altSpecKeys=alternates,
                   role=role, status=status, note=note)
        _refresh_board(event)
    result = _public_signup(row)
    if token and secrets.compare_digest(_digest(token), row["tokenHash"]):
        result["token"] = token
    return {"signup": result}


def delete_signup(event_id, signup_id, token, *, admin=False, link=""):
    with _edit(event_id, signup=True) as event:
        manager = admin or _permission(event, link) == "edit"
        event["signups"].remove(_editable(event, signup_id, token, manager))
        _refresh_board(event)
    return {"ok": True}


def update_groups(payload, *, automatic, admin=False, link=""):
    with _edit(payload.get("eventId")) as event:
        if not admin and _permission(event, link) != "edit":
            raise AuthError("请使用管理员提供的本场编辑链接。")
        board = event["grouping"]
        if automatic:
            board.update(_rules(payload, event["edition"], board))
            board.update(auto_assign_groups(**_board_args(event)))
        else:
            if not isinstance(payload.get("groups"), list):
                raise ValueError("请提交调整后的团队名单。")
            reserve_ids = payload.get("reserveIds", [])
            if not isinstance(reserve_ids, list):
                raise ValueError("请提交有效的候补名单。")
            _apply_manual(event, payload["groups"], reserve_ids=reserve_ids)
    return {"event": _public(event)}
