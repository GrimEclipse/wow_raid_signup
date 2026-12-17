"""Guild-level invitations and compatibility with existing event documents."""
import concurrent.futures
import json
import sqlite3
import unittest
from contextlib import closing
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from unittest.mock import patch

import raid_signup_store as store
import test_server

INVITE_CODE = r"^[A-HJ-NP-Z2-9]{10}$"


class GuildFlow(unittest.TestCase):
    # Reuse the isolated HTTP fixture without inheriting its test cases.
    api = test_server.SignupFlow.api
    issue = test_server.SignupFlow.issue

    def setUp(self):
        test_server.SignupFlow.setUp(self)
        self.api("admin/login", {"secret": "local-test"})

    def guild(self, name):
        return self.api("admin/guilds", {"name": name}, admin=True)["guild"]

    def invite(self, guild, **options):
        return self.api("admin/guild-links", {"guildId": guild["id"], **options}, admin=True)["token"]

    def raid(self, guild=None, **fields):
        payload = {**self.event, **fields}
        if guild:
            payload["guildId"] = guild["id"]
        return self.api("admin/events", payload, admin=True)["event"]["id"]

    def first_visit(self, link, signup=None):
        """Capture a new browser identity from either entry point."""
        headers = {"X-Event-Token": link, "Content-Type": "application/json", "X-Forwarded-Proto": "https"}
        with closing(HTTPConnection(*self.http.server_address, timeout=10)) as conn:
            if signup is None:
                conn.request("GET", "/api/document", headers=headers)
            else:
                conn.request("POST", "/api/signups", json.dumps(signup), headers)
            response = conn.getresponse()
            data = json.loads(response.read())
            self.assertEqual(response.status, 200, data)
            cookie = SimpleCookie(response.getheader("Set-Cookie"))["raid_signup_browser"]
        self.assertRegex(cookie.value, r"^[A-Za-z0-9_-]{43}$")
        self.assertTrue(cookie["httponly"])
        self.assertTrue(cookie["secure"])
        self.assertEqual(cookie["samesite"].lower(), "strict")
        self.assertEqual(cookie["path"], "/api")
        self.assertGreater(int(cookie["max-age"]), 0)
        self.assertNotIn(cookie.value, json.dumps(data))
        return {"Cookie": f"{cookie.key}={cookie.value}"}, data

    def test_home_includes_only_explicitly_public_raids_across_guilds(self):
        a, b, hidden = self.guild("甲"), self.guild("乙"), self.guild("丙")
        unassigned = self.raid()
        private = self.raid(a)
        with store._edit(private) as legacy:
            legacy.pop("public", None)
        self.raid(hidden)
        empty = self.api("document")
        self.assertTrue(empty["supportsPublicEvents"])
        self.assertEqual(empty["guilds"], [])
        self.assertEqual(empty["events"], [])
        first = self.raid(a, public=True, date="2026-12-16")
        second = self.raid(b, public=True, open=False)
        third = self.raid(a, public=True, date="2026-12-17")
        home = self.api("document")
        self.assertIsNone(home["access"])
        self.assertCountEqual(home["guilds"], [a, b])
        self.assertEqual([(e["id"], e["guildId"]) for e in home["events"]],
                         [(second, b["id"]), (first, a["id"]), (third, a["id"])])
        self.assertFalse(home["events"][0]["open"])
        self.assertTrue(all(e["public"] for e in home["events"]))
        self.assertCountEqual([e["id"] for e in self.api("document", link=self.invite(a))["events"]],
                              [private, first, third])
        admin = self.api("document", admin=True)
        self.assertCountEqual(admin["guilds"], [a, b, hidden])
        self.assertEqual(len(admin["events"]), 6)
        self.assertTrue(any(e["id"] == unassigned and not e["public"] for e in admin["events"]))
        self.api("admin/events", {"id": second, "public": False}, admin=True)
        self.assertEqual(self.api("document")["guilds"], [a])
        self.api("admin/events/" + first, method="DELETE", admin=True)
        self.api("admin/events", {"id": third, "guildId": None}, admin=True)
        self.assertEqual(self.api("document")["events"], [])
        self.assertEqual(self.api("document")["guilds"], [])
        moved = self.api("admin/events", {"id": third, "guildId": b["id"]}, admin=True)["event"]
        self.assertFalse(moved["public"])

    def test_only_admin_can_publish_and_only_a_guild_raid_can_be_public(self):
        guild = self.guild("公开权限")
        event_id, invite = self.raid(guild), self.invite(guild)
        editor = self.issue(event_id, "edit")
        self.api("admin/events", {**self.event, "public": True}, admin=True, status=400)
        self.api("admin/events", {"id": self.raid(), "public": True}, admin=True, status=400)
        for invalid in (1, 0, "true", None, [], {}):
            self.api("admin/events", {"id": event_id, "public": invalid}, admin=True, status=400)
        for link in (None, invite, editor, self.issue(event_id)):
            for public in (True, False):
                self.api("admin/events", {"id": event_id, "public": public}, link=link, status=403)
        self.assertEqual(self.api("document")["events"], [])
        self.api("admin/events", {"id": event_id, "public": True}, admin=True)
        self.api("admin/events", {"id": event_id, "title": "周末团"}, link=editor)
        self.api("admin/events", {"id": event_id, "open": False}, admin=True)
        visible, = self.api("document")["events"]
        self.assertTrue(visible["public"])
        self.assertEqual(visible["title"], "周末团")
        self.assertFalse(visible["open"])

    def test_public_and_legacy_previews_only_contain_counts_even_for_a_returning_player(self):
        guild = self.guild("预览")
        rules = {"perGroup": {"tank": 1, "healer": 1, "dps": 0}, "mandatoryClasses": ["shaman"]}
        event_id = self.raid(guild, public=True, notes="公开集合地点", grouping={"requirements": rules})
        invite, editor, legacy = self.invite(guild), self.issue(event_id, "edit"), self.issue(event_id)
        body = {**self.person, "eventId": event_id}
        browser, result = self.first_visit(invite, {**body, "status": "late", "note": "私人迟到原因"})
        self.api("signups", {**body, "name": "坦克角色", "role": "tank", "classKey": "druid",
                             "specKey": "druid-guardian"}, admin=True)
        self.api("signups", {**body, "name": "候补角色", "role": "dps", "specKey": "shaman-elemental"},
                 admin=True)
        self.api("signups", {**body, "name": "请假角色", "status": "no"}, admin=True)
        self.api("admin/auto-group", {"eventId": event_id}, link=editor)
        full, = self.api("document", link=invite, extra_headers=browser)["events"]
        self.assertTrue(full["signups"][0]["mine"])
        self.assertEqual(len(full["grouping"]["groups"][0]["assignments"]), 2)
        self.assertEqual(len(full["grouping"]["unassigned"]), 1)
        for link in (None, legacy):
            doc = self.api("document", link=link, extra_headers=browser)
            preview, = doc["events"]
            self.assertEqual(preview["summary"], {"tank": 1, "healer": 1, "dps": 1, "late": 1, "leave": 1})
            self.assertEqual(preview["notes"], "公开集合地点")
            self.assertEqual(preview["signups"], [])
            for field in ("requirements", "mode", "groupCount"):
                self.assertEqual(preview["grouping"][field], full["grouping"][field])
            for field in ("groups", "unassigned", "deficits"):
                self.assertEqual(preview["grouping"][field], [])
            raw = json.dumps(doc, ensure_ascii=False)
            for row in full["signups"]:
                self.assertNotIn(row["name"], raw)
                self.assertNotIn(row["id"], raw)
            for value in ("私人迟到原因", invite, legacy, editor, result["signup"]["token"],
                          "browserHash", "tokenHash", "hasSignupLink", '"mine":'):
                self.assertNotIn(value, raw)

    def test_public_event_requires_current_guild_invite_even_with_cookie_or_personal_token(self):
        guild, other = self.guild("报名工会"), self.guild("另一工会")
        event_id = self.raid(guild, public=True)
        old, legacy = self.invite(guild), self.issue(event_id)
        body = {**self.person, "eventId": event_id}
        browser, result = self.first_visit(old, body)
        current = self.invite(guild, rotate=True)
        row = result["signup"]
        change = {**body, "id": row["id"], "note": "测试修改"}
        path = f"signups/{row['id']}?eventId={event_id}"
        for link in (None, guild["id"], old, self.invite(other), legacy):
            self.api("signups", {**body, "name": "第二人"}, link=link, status=403)
            for ownership in ({"token": row["token"]}, {"extra_headers": browser}):
                self.api("signups", change, link=link, status=403, **ownership)
                self.api(path, method="DELETE", link=link, status=403, **ownership)
        self.api("signups", change, link=current, token=row["token"])
        self.api(path, method="DELETE", link=current, extra_headers=browser)
        self.assertEqual(self.api("document")["events"][0]["summary"]["healer"], 0)

    def test_only_admin_can_create_rename_and_issue_invites(self):
        self.api("admin/guilds", {"name": "无权限"}, status=403)
        for name in ("   ", "龙" * 41, None, 42):
            self.api("admin/guilds", {"name": name}, admin=True, status=400)
        a = self.guild("  Avalon  ")
        self.assertEqual(a["name"], "Avalon")
        self.api("admin/guilds", {"name": "avalon"}, admin=True, status=409)
        b = self.guild("第二工会")
        rename = {"id": a["id"], "name": "新名字"}
        self.api("admin/guilds", {**rename, "name": b["name"]}, admin=True, status=409)
        self.api("admin/guilds", {"id": "missing", "name": "新名字"}, admin=True, status=404)
        self.api("admin/guild-links", {"guildId": "missing"}, admin=True, status=404)
        self.api("admin/guild-links", {"guildId": a["id"], "rotate": "false"}, admin=True, status=400)
        self.api("admin/events", {**self.event, "guildId": "missing"}, admin=True, status=404)
        key = self.invite(a)
        self.assertRegex(key, INVITE_CODE)
        for credential in (None, key, self.issue(self.raid(a), "edit")):
            self.api("admin/guilds", {"name": "伪造工会"}, link=credential, status=403)
            self.api("admin/guilds", rename, link=credential, status=403)
            for rotate in (False, True):
                self.api("admin/guild-links", {"guildId": a["id"], "rotate": rotate},
                         link=credential, status=403)
        self.assertEqual(self.api("admin/guilds", rename, admin=True)["guild"], rename)
        self.assertEqual(self.invite(a), key)
        self.assertEqual(self.api("document", link=key)["guilds"], [rename])

    def test_short_codes_accept_lowercase_and_legacy_link_is_case_sensitive(self):
        guild = self.guild("手输邀请码")
        event_id = self.raid(guild)
        old = "AbZ2_" * 8 + "-ax"
        with closing(sqlite3.connect(store.DB_PATH)) as db, db:
            db.execute("UPDATE guilds SET token=? WHERE id=?", (old, guild["id"]))
        store.initialize()
        self.assertEqual(self.invite(guild), old)
        self.assertEqual(self.api("document", link=old)["guilds"], [guild])
        self.assertIsNone(self.api("document", link=old.lower())["access"])
        self.api("signups", {**self.person, "eventId": event_id}, link=old)
        new = self.invite(guild, rotate=True)
        self.assertRegex(new, INVITE_CODE)
        self.assertIsNone(self.api("document", link=old)["access"])
        self.assertEqual(self.api("document", link=new.lower())["guilds"], [guild])
        self.api("signups", {**self.person, "eventId": event_id, "name": "次日"}, link=new.lower())

    def test_one_signup_per_browser_survives_link_changes_and_ends_on_cancellation(self):
        guild = self.guild("同浏览器")
        first, later = self.raid(guild), self.raid(guild)
        key, editor, signup = self.invite(guild), self.issue(first, "edit"), self.issue(first)
        browser, _ = self.first_visit(key)
        body = {**self.person, "eventId": first}
        row = self.api("signups", body, link=key, extra_headers=browser)["signup"]
        another = {**body, "name": "其他角色"}
        self.api("signups", another, link=signup, extra_headers=browser, status=403)
        for link in (key, editor):
            self.api("signups", another, link=link, extra_headers=browser, status=409)
        new = self.invite(guild, rotate=True)
        self.api("signups", another, link=new, extra_headers=browser, status=409)
        self.api("signups", {**body, "eventId": later}, link=new, extra_headers=browser)
        change = {**body, "id": row["id"], "name": "更名", "status": "no"}
        self.api("signups", change, link=new, extra_headers=browser)
        self.api("signups", another, link=new, extra_headers=browser, status=409)
        path = f"signups/{row['id']}?eventId={first}"
        self.api(path, method="DELETE", link=new, extra_headers=browser)
        self.api("signups", another, link=new, extra_headers=browser)
        events = self.api("document", link=new, extra_headers=browser)["events"]
        self.assertEqual([e["signups"][0]["name"] for e in events], ["其他角色", body["name"]])
        self.assertTrue(all(len(e["signups"]) == 1 and e["signups"][0]["mine"] for e in events))

    def test_cookie_ownership_is_private_and_does_not_spread_to_group_assignments(self):
        guild = self.guild("浏览器隔离")
        event_id, key = self.raid(guild), self.invite(guild)
        body = {**self.person, "eventId": event_id}
        first, result = self.first_visit(key, body)
        owner = result["signup"]
        second, result = self.first_visit(key, {**body, "name": "另一人"})
        other = result["signup"]
        self.assertNotEqual(first, second)
        change = {**body, "id": owner["id"], "note": "确认"}
        self.api("signups", change, link=key, extra_headers=second, status=403)
        self.api(f"signups/{owner['id']}?eventId={event_id}", method="DELETE",
                 link=key, extra_headers=second, status=403)
        self.api("signups", change, link=key, extra_headers=first)
        self.api("signups", change, token=owner["token"], status=403)
        self.api("signups", change, link=key, token=owner["token"])
        self.api("admin/auto-group", {"eventId": event_id}, admin=True)
        single = self.issue(event_id)
        for credentials, expected in ((first, [owner["id"]]), (second, [other["id"]]), ({}, [])):
            for link in (key, single, None):
                headers = credentials.copy()
                if not link:
                    headers["Cookie"] = "; ".join(filter(None, (self.cookie, headers.get("Cookie"))))
                doc = self.api("document", link=link, extra_headers=headers)
                event, = doc["events"]
                if link == single:
                    self.assertEqual(event["signups"], [])
                    self.assertEqual(event["summary"]["healer"], 2)
                else:
                    self.assertEqual([s["id"] for s in event["signups"] if s.get("mine")], expected)
                self.assertNotIn('"mine":', json.dumps(event["grouping"]))
                for row in event["signups"]:
                    if row["id"] not in expected:
                        self.assertNotIn("mine", row)
                    self.assertTrue(set(row) <= {"id", "name", "classKey", "role", "status", "specKey",
                                                 "altSpecKeys", "note", "mine"})
                for secret in (first["Cookie"].split("=")[1], second["Cookie"].split("=")[1],
                               owner["token"], other["token"], "browserHash", "tokenHash"):
                    self.assertNotIn(secret, json.dumps(doc))

    def test_collaborator_has_one_signup_but_admin_can_register_multiple_people(self):
        event_id = self.raid(self.guild("代报名"))
        editor = self.issue(event_id, "edit")
        browser, _ = self.first_visit(editor)
        body = {**self.person, "eventId": event_id}
        self.api("signups", body, link=editor, extra_headers=browser)
        self.api("signups", {**body, "name": "第二人"}, link=editor, extra_headers=browser, status=409)
        admin = {"Cookie": self.cookie + "; " + browser["Cookie"]}
        for name in ("第二人", "第三人"):
            self.api("signups", {**body, "name": name}, extra_headers=admin)
        rows = self.api("document", extra_headers=admin)["events"][0]["signups"]
        self.assertEqual(len(rows), 3)
        self.assertEqual([s["name"] for s in rows if s.get("mine")], [self.person["name"]])

    def test_logout_does_not_turn_admin_entries_into_personal_signups(self):
        guild = self.guild("管理员代填")
        event_id, invite = self.raid(guild), self.invite(guild)
        browser, _ = self.first_visit(invite)
        admin = {"Cookie": self.cookie + "; " + browser["Cookie"]}
        body = {**self.person, "eventId": event_id}
        for name in ("代填甲", "代填乙"):
            row = self.api("signups", {**body, "name": name}, extra_headers=admin)["signup"]
            self.assertNotIn("token", row)
        self.api("admin/logout", {}, extra_headers=admin)
        self.api("signups", {**body, "id": row["id"]}, link=invite, extra_headers=browser, status=403)
        self.api(f"signups/{row['id']}?eventId={event_id}", method="DELETE",
                 link=invite, extra_headers=browser, status=403)
        mine = self.api("signups", body, link=invite, extra_headers=browser)["signup"]
        self.assertIn("token", mine)
        rows = self.api("document", link=invite, extra_headers=browser)["events"][0]["signups"]
        self.assertEqual([s["id"] for s in rows if s.get("mine")], [mine["id"]])

    def test_concurrent_submissions_from_one_browser_only_register_once(self):
        guild = self.guild("同时提交")
        event_id, key = self.raid(guild), self.invite(guild)
        browser, _ = self.first_visit(key)
        headers = {**browser, "X-Event-Token": key, "Content-Type": "application/json"}

        def submit(name):
            payload = {**self.person, "eventId": event_id, "name": name}
            with closing(HTTPConnection(*self.http.server_address, timeout=10)) as conn:
                conn.request("POST", "/api/signups", json.dumps(payload), headers)
                response = conn.getresponse()
                response.read()
                return response.status

        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            self.assertCountEqual(pool.map(submit, ["甲", "乙", "丙"]), [200, 409, 409])
        rows = self.api("document", link=key, extra_headers=browser)["events"][0]["signups"]
        self.assertEqual(len(rows), 1)
        self.assertTrue(rows[0]["mine"])

    def test_previewing_an_empty_guild_does_not_inherit_admin_rights(self):
        guild = self.guild("新建工会")
        key = self.invite(guild)
        preview = self.api("document", admin=True, link=key)
        self.assertEqual(preview["access"], {"kind": "guild", "guildId": guild["id"]})
        self.assertEqual(preview["events"], [])
        self.assertEqual(preview["guilds"], [guild])
        event_id = self.raid(guild)
        self.api("admin/events", {"id": event_id, "open": False}, admin=True, link=key, status=403)
        self.api("admin/auto-group", {"eventId": event_id}, admin=True, link=key, status=403)
        self.api("admin/guild-links", {"guildId": guild["id"]}, admin=True, link=key, status=403)
        self.api("admin/events", {"id": event_id, "open": False}, admin=True)
        self.assertFalse(self.api("document", link=key)["events"][0]["open"])

    def test_one_invite_covers_existing_and_future_raids_only_in_its_guild(self):
        a, b = self.guild("第一工会"), self.guild("第二工会")
        unassigned, first, other = self.raid(), self.raid(a), self.raid(b)
        key = self.invite(a)
        self.assertEqual([e["id"] for e in self.api("document", link=key)["events"]], [first])
        later = self.raid(a, date="2027-01-31", title="下个月的活动")
        for event_id in (first, later):
            self.api("signups", {**self.person, "eventId": event_id}, link=key)
        for event_id in (other, unassigned):
            self.api("signups", {**self.person, "eventId": event_id, "guildId": a["id"]},
                     link=key, status=403)
        for credential in (None, a["id"], self.invite(b)):
            self.api("signups", {**self.person, "eventId": first, "name": "未授权"},
                     link=credential, status=403)
        guest = self.api("document")
        self.assertTrue(guest["supportsGuilds"])
        self.assertEqual(guest["guilds"], [])
        self.assertEqual(guest["events"], [])
        manager = self.api("document", admin=True)
        self.assertCountEqual(manager["guilds"], [a, b])
        self.assertCountEqual([e["id"] for e in manager["events"]], [unassigned, first, other, later])
        self.assertIsNone(next(e["guildId"] for e in manager["events"] if e["id"] == unassigned))
        doc = self.api("document", link=key)
        self.assertEqual(doc["access"], {"kind": "guild", "guildId": a["id"]})
        self.assertEqual(doc["guilds"], [a])
        self.assertEqual([e["id"] for e in doc["events"]], [first, later])
        for event in doc["events"]:
            self.assertEqual(event["guildId"], a["id"])
            self.assertEqual(len(event["signups"]), 1)
        self.assertEqual(self.api("document", link=key, admin=True)["events"], doc["events"])
        for response in (doc, manager, guest):
            self.assertNotIn(key, json.dumps(response))
            self.assertNotIn("tokenHash", json.dumps(response))

    def test_guild_link_allows_own_signup_not_management_or_other_players(self):
        guild = self.guild("工会一")
        first, key = self.raid(guild), self.invite(guild)
        body = {**self.person, "eventId": first}
        row = self.api("signups", body, link=key)["signup"]
        other = self.api("signups", {**body, "name": "其他团员"}, link=key)["signup"]
        edit = {**body, "id": row["id"], "status": "late", "note": "晚到十分钟"}
        path = f"signups/{row['id']}?eventId={first}"
        for token in (None, key, other["token"]):
            self.api("signups", edit, link=key, token=token, status=403)
            self.api(path, method="DELETE", link=key, token=token, status=403)
        self.api("signups", edit, link=key, token=row["token"])
        self.api("admin/events", {**self.event, "guildId": guild["id"]}, link=key, status=403)
        self.api("admin/events", {"id": first, "title": "改名"}, link=key, status=403)
        self.api("admin/events", {"id": first, "open": False}, link=key, status=403)
        self.api("admin/events/" + first, method="DELETE", link=key, status=403)
        self.api("admin/links", {"eventId": first, "kind": "edit"}, link=key, status=403)
        for route in ("admin/auto-group", "admin/groups"):
            self.api(route, {"eventId": first}, link=key, status=403)
        closed = self.api("admin/events", {"id": first, "open": False}, admin=True)["event"]
        self.assertEqual(closed["guildId"], guild["id"])
        self.assertEqual(closed["signups"][0]["note"], edit["note"])
        self.api("signups", {**body, "name": "后来者"}, link=key, status=409)
        self.api("signups", edit, link=key, token=row["token"], status=409)
        self.api(path, method="DELETE", link=key, token=row["token"], status=409)
        self.api("admin/events", {"id": first, "open": True}, admin=True)
        self.api(path, method="DELETE", link=key, token=row["token"])
        rows = self.api("document", link=key)["events"][0]["signups"]
        self.assertEqual([s["id"] for s in rows], [other["id"]])

    def test_rotating_invite_revokes_all_its_raids_but_not_personal_ownership(self):
        a, b = self.guild("甲"), self.guild("乙")
        key, unrelated = self.invite(a), self.invite(b)
        first, second = self.raid(a), self.raid(a)
        body = {**self.person, "eventId": first}
        member = self.api("signups", body, link=key)["signup"]
        replacement = self.invite(a, rotate=True)
        self.assertNotEqual(replacement, key)
        self.assertEqual(self.invite(a), replacement)
        self.assertEqual(self.invite(b), unrelated)
        for expired in (key, "x" * 43):
            doc = self.api("document", link=expired)
            self.assertIsNone(doc["access"])
            self.assertEqual(doc["guilds"], [])
            self.assertEqual(doc["events"], [])
        for event_id in (first, second):
            signup = {**self.person, "eventId": event_id, "name": "新人"}
            self.api("signups", signup, link=key, status=403)
            self.api("signups", signup, link=replacement)
        edit = {**body, "id": member["id"], "note": "到场"}
        for expired in (key, unrelated, None):
            self.api("signups", edit, link=expired, token=member["token"], status=403)
        self.api("signups", edit, link=replacement, token=member["token"])
        doc = self.api("document", link=replacement)
        self.assertEqual(doc["events"][0]["signups"][0]["note"], "到场")
        for secret in (member["token"], key, replacement, unrelated):
            self.assertNotIn(secret, json.dumps(doc))

    def test_admin_can_find_and_reset_a_legacy_signup_link_after_moving_to_a_guild(self):
        guild = self.guild("迁入活动")
        key, event_id = self.invite(guild), self.raid()
        previous = self.issue(event_id)
        self.assertTrue(self.api("document", admin=True)["events"][0]["hasSignupLink"])
        self.api("admin/events", {"id": event_id, "guildId": guild["id"]}, admin=True)
        self.assertTrue(self.api("document", admin=True)["events"][0]["hasSignupLink"])
        self.assertNotIn("hasSignupLink", self.api("document", link=key)["events"][0])
        current = self.issue(event_id, rotate=True)
        self.assertNotEqual(previous, current)
        self.assertIsNone(self.api("document", link=previous)["access"])
        self.assertEqual(self.api("document", link=key)["events"][0]["id"], event_id)

    def test_moving_a_raid_updates_scope_and_preserves_single_event_links(self):
        a, b = self.guild("甲"), self.guild("乙")
        first, second = self.raid(a), self.raid(b)
        key_a, key_b = self.invite(a), self.invite(b)
        editor, signup = self.issue(first, "edit"), self.issue(first)
        for guild_id in (a["id"], b["id"], None):
            self.api("admin/events", {"id": first, "guildId": guild_id}, link=editor, status=403)
        self.api("admin/events", {"id": first, "guildId": "missing"}, admin=True, status=404)
        self.api("admin/events", {"id": first, "title": "改期"}, link=editor)
        self.api("signups", {**self.person, "eventId": first}, link=key_a)
        before = self.api("admin/auto-group", {"eventId": first}, link=editor)["event"]
        moved = self.api("admin/events", {"id": first, "guildId": b["id"]}, admin=True)["event"]
        self.assertEqual(moved, {**before, "guildId": b["id"]})
        self.assertEqual(self.api("document", link=key_a)["events"], [])
        self.assertCountEqual([e["id"] for e in self.api("document", link=key_b)["events"]], [first, second])
        body = {**self.person, "eventId": first, "name": "新团员"}
        self.api("signups", body, link=key_a, status=403)
        self.api("signups", body, link=key_b)
        for kind, invitation in (("signup", signup), ("edit", editor)):
            doc = self.api("document", link=invitation)
            self.assertEqual(doc["access"], {"eventId": first, "kind": kind})
            self.assertEqual(doc["guilds"], [b])
            self.assertEqual([e["id"] for e in doc["events"]], [first])
            self.api("signups", {**body, "eventId": second}, link=invitation, status=403)
        self.api("signups", {**body, "name": "单场团员"}, link=signup, status=403)
        self.api("admin/auto-group", {"eventId": first}, link=editor)
        self.api("admin/events", {"id": first, "guildId": None}, admin=True)
        self.assertEqual(self.api("document")["events"], [])
        self.assertEqual([e["id"] for e in self.api("document", link=editor)["events"]], [first])
        self.api("signups", {**body, "name": "移出后"}, link=key_b, status=403)

    def test_existing_events_table_upgrades_without_losing_board_links_or_tokens(self):
        event_id = self.raid()
        signup, editor = self.issue(event_id), self.issue(event_id, "edit")
        body = {**self.person, "eventId": event_id, "altSpecKeys": ["shaman-elemental"]}
        member = self.api("signups", body, link=editor)["signup"]
        original = self.api("admin/auto-group", {"eventId": event_id}, link=editor)["event"]
        with closing(sqlite3.connect(store.DB_PATH)) as db:
            legacy = json.loads(db.execute("SELECT body FROM events WHERE id=?", (event_id,)).fetchone()[0])
        legacy.pop("guildId", None)
        legacy.pop("public", None)
        with patch.object(store, "DB_PATH", store.DB_PATH.with_name("before-guilds.db")):
            with closing(sqlite3.connect(store.DB_PATH)) as db, db:
                db.execute("CREATE TABLE events (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
                db.execute("INSERT INTO events VALUES (?, ?)", (event_id, json.dumps(legacy)))
            store.initialize()
            self.assertEqual(self.api("document")["events"], [])
            self.assertEqual(self.api("document", admin=True)["events"], [{**original, "hasSignupLink": True}])
            self.assertFalse(original["public"])
            guild = self.guild("新工会")
            invite = self.invite(guild)
            self.api("admin/events", {"id": event_id, "guildId": guild["id"]}, admin=True)
            store.initialize()
            self.assertEqual(self.api("document")["events"], [])
            for invitation in (invite, editor):
                doc = self.api("document", link=invitation)
                self.assertEqual(doc["events"], [{**original, "guildId": guild["id"]}])
            summary, = self.api("document", link=signup)["events"]
            self.assertEqual(summary["id"], event_id)
            self.assertEqual(summary["signups"], [])
            self.assertEqual(summary["summary"]["healer"], 1)
            self.api("signups", {**body, "id": member["id"], "note": "已确认"},
                     link=invite, token=member["token"])

    def test_campaign_import_is_not_repeated_after_assigning_a_guild(self):
        attendance = {self.event["date"]: {"status": "late", "note": "晚到十分钟"}}
        player = {**self.person, "id": "old", "token": "legacy-test", "days": attendance}
        campaign = {"activityDays": [{**self.event, "notes": "旧活动说明"}], "signups": [player]}
        with patch.object(store, "DB_PATH", store.DB_PATH.with_name("campaign.db")):
            with closing(sqlite3.connect(store.DB_PATH)) as db, db:
                db.execute("CREATE TABLE signup_state (id INTEGER PRIMARY KEY, body TEXT NOT NULL)")
                db.execute("INSERT INTO signup_state VALUES (1, ?)", (json.dumps({"campaign": campaign}),))
            store.initialize()
            self.assertEqual(self.api("document")["events"], [])
            event, = self.api("document", admin=True)["events"]
            self.assertIsNone(event["guildId"])
            self.assertEqual(event["signups"][0]["note"], "晚到十分钟")
            guild = self.guild("老团")
            self.api("admin/events", {"id": event["id"], "guildId": guild["id"]}, admin=True)
            store.initialize()
            self.assertEqual(self.api("document")["events"], [])
            self.assertEqual(self.api("document", link=self.invite(guild))["events"],
                             [{**event, "guildId": guild["id"]}])
            self.api("signups", {**self.person, "id": player["id"], "eventId": event["id"]},
                     link=self.invite(guild), token=player["token"])
