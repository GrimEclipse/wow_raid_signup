"""Integration checks using a temporary database and ephemeral loopback port."""
import concurrent.futures
import json
import re
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

import raid_signup_store as store
from server import RaidServer


class SignupFlow(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        db = patch.object(store, "DB_PATH", Path(tmp.name) / "test.db")
        db.start()
        self.addCleanup(db.stop)
        store.initialize()
        self.http = RaidServer(("127.0.0.1", 0), "local-test")
        thread = threading.Thread(target=self.http.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.http.shutdown)
        self.cookie = ""
        self.guild_id = None
        self.event = {"date": "2026-12-15", "title": "黑翼之巢", "startTime": "20:00"}
        self.person = {"name": "星光", "role": "healer", "classKey": "shaman",
                       "specKey": "shaman-restoration", "status": "yes"}

    def api(self, route, payload=None, *, admin=False, token=None, method=None, status=200,
            origin=None, link=None, extra_headers=None):
        conn = HTTPConnection(*self.http.server_address, timeout=10)
        headers = {"Content-Type": "application/json", **(extra_headers or {})}
        if link:
            headers["X-Event-Token"] = link
        if admin:
            headers["Cookie"] = self.cookie
        if token:
            headers["X-Signup-Token"] = token
        if origin:
            headers["Origin"] = origin
        try:
            conn.request(method or ("GET" if payload is None else "POST"), "/api/" + route,
                         None if payload is None else json.dumps(payload), headers)
            response = conn.getresponse()
            data = json.loads(response.read())
            self.assertEqual(response.status, status, data)
            if route == "admin/login" and status == 200:
                cookie = response.getheader("Set-Cookie")
                self.assertIn("HttpOnly", cookie)
                self.assertIn("SameSite=Strict", cookie)
                self.cookie = cookie.split(";")[0]
            return data
        finally:
            conn.close()

    def create(self, **fields):
        self.api("admin/login", {"secret": "local-test"})
        if self.guild_id is None:
            self.guild_id = self.api("admin/guilds", {"name": "测试工会"}, admin=True)["guild"]["id"]
            self.member_link = self.api("admin/guild-links", {"guildId": self.guild_id}, admin=True)["token"]
        event = {**self.event, "guildId": self.guild_id, **fields}
        return self.api("admin/events", event, admin=True)["event"]["id"]

    def member_events(self):
        return self.api("document", link=self.member_link)["events"]

    def issue(self, event_id, kind="signup", rotate=False):
        return self.api("admin/links", {"eventId": event_id, "kind": kind, "rotate": rotate},
                        admin=True)["token"]

    def test_local_admin_restriction_is_optional(self):
        host = {"Host": "raid.example.com", "X-Forwarded-Proto": "https"}
        self.api("admin/login", {"secret": "local-test"}, extra_headers=host,
                 origin="https://raid.example.com")
        self.assertTrue(self.api("document", admin=True, extra_headers=host)["isAdmin"])
        self.http.local_admin_only = True
        for headers in (host, {"Host": "raid.example.com"}, {"X-Forwarded-For": "192.0.2.1"}):
            doc = self.api("document", admin=True, extra_headers=headers)
            self.assertFalse(doc["adminLoginAllowed"])
            self.assertFalse(doc["isAdmin"])
            self.api("admin/login", {"secret": "local-test"}, extra_headers=headers, status=403)
            self.api("admin/events", self.event, admin=True, extra_headers=headers, status=403)
        self.assertTrue(self.api("document", admin=True)["adminLoginAllowed"])
        self.assertTrue(self.api("document", admin=True)["isAdmin"])

    def test_link_permissions_and_revocation(self):
        first, second = self.create(), self.create()
        signup_link = self.issue(first)
        editor = self.issue(first, "edit")
        self.assertNotEqual(editor, signup_link)
        self.assertEqual(self.issue(first), signup_link)
        self.assertIsNone(self.api("document")["access"])
        self.assertEqual(self.api("document", link=editor)["access"], {"kind": "edit", "eventId": first})
        body = {**self.person, "eventId": first}
        self.api("signups", body, status=403)
        for link in (signup_link, editor):
            self.api("signups", {**body, "eventId": second}, link=link, status=403)
            self.api("admin/auto-group", {"eventId": second}, link=link, status=403)
            self.api("admin/events", {"id": second, "title": "跨场编辑"}, link=link, status=403)
            self.api("admin/events", self.event, link=link, status=403)
            self.api("admin/events", {"id": first, "open": False}, link=link, status=403)
            self.api("admin/events/" + first, method="DELETE", link=link, status=403)
            self.api("admin/links", {"eventId": first, "kind": "edit"}, link=link, status=403)
        self.api("admin/events", {"id": first, "title": "测试"}, link=signup_link, status=403)
        self.api("admin/auto-group", {"eventId": first}, link=signup_link, status=403)
        legacy = self.api("document", link=signup_link)
        self.assertEqual(legacy["access"], {"kind": "signup", "eventId": first})
        self.assertEqual([event["id"] for event in legacy["events"]], [first])
        self.api("signups", body, link=signup_link, status=403)
        created = self.api("signups", body, link=self.member_link)["signup"]
        patch_signup = {**body, "id": created["id"], "name": "团员新名"}
        self.api("signups", patch_signup, link=signup_link, status=403)
        self.api("signups", patch_signup, token=created["token"], link=signup_link, status=403)
        self.api("signups", patch_signup, token=created["token"], link=self.member_link)
        for credentials in ({"link": editor}, {"admin": True}):
            changed = self.api("signups", patch_signup, **credentials)
            self.assertNotIn("token", changed["signup"])
            self.assertNotIn("tokenHash", changed["signup"])
        saved = self.api("admin/events", {"id": first, "title": "协作编辑"}, link=editor)
        self.assertEqual(saved["event"]["title"], "协作编辑")
        grouped = self.api("admin/auto-group", {"eventId": first}, link=editor)
        for doc in (self.api("document", link=editor), grouped, saved):
            for key in (signup_link, editor, created["token"], "tokenHash"):
                self.assertNotIn(key, json.dumps(doc))
        self.assertNotEqual(self.issue(first, rotate=True), signup_link)
        self.assertIsNone(self.api("document", link=signup_link)["access"])
        self.api("signups", body, link=signup_link, status=403)
        path = f"signups/{created['id']}?eventId={first}"
        self.api("admin/events", {"id": first, "open": False}, admin=True)
        self.api(path, link=editor, method="DELETE", status=409)
        self.api("admin/events", {"id": first, "open": True}, admin=True)
        rotated = self.issue(first, "edit", rotate=True)
        self.api(path, link=editor, method="DELETE", status=403)
        self.api(path, link=rotated, method="DELETE")

    def test_spec_validation_and_edition_change(self):
        event_id = self.create()
        link = self.member_link
        person = {**self.person, "eventId": event_id, "classKey": "druid", "role": "tank"}
        for spec in ("", "shaman-restoration", "druid-balance", "druid-feral"):
            self.api("signups", {**person, "specKey": spec}, link=link, status=400)
        self.api("signups", {**person, "specKey": "druid-guardian"}, link=link)
        self.assertEqual(self.member_events()[0]["signups"][0]["specKey"], "druid-guardian")
        self.api("signups", {**person, "name": "潜行", "role": "dps", "classKey": "rogue",
                             "specKey": "rogue-outlaw"}, link=link)
        self.api("admin/events", {"id": event_id, "edition": "classic"},
                 link=self.issue(event_id, "edit"), status=409)

    def test_multiple_alternate_specs_never_change_grouping_role(self):
        rules = {"requirements": {"perGroup": {"tank": 1, "healer": 1, "dps": 0}}}
        event_id = self.create(grouping=rules)
        body = {**self.person, "eventId": event_id, "classKey": "druid", "specKey": "druid-balance",
                "role": "dps", "altSpecKeys": ["druid-guardian", "druid-restoration", "druid-feral"]}
        saved = self.api("signups", body, link=self.member_link)["signup"]
        self.assertEqual(saved["altSpecKeys"], body["altSpecKeys"])
        self.assertEqual(self.member_events()[0]["signups"][0]["altSpecKeys"], body["altSpecKeys"])
        editor = self.issue(event_id, "edit")
        board = self.api("admin/auto-group", {"eventId": event_id}, link=editor)["event"]["grouping"]
        self.assertEqual(board["groups"][0]["assignments"], [])
        self.assertEqual(board["unassigned"][0]["role"], "dps")
        manual = {"eventId": event_id, "groups": [{"id": "g1", "signupIds": [saved["id"]]}]}
        board = self.api("admin/groups", manual, link=editor)["event"]["grouping"]
        self.assertEqual(board["groups"][0]["roleCounts"], {"tank": 0, "healer": 0, "dps": 1})
        self.assertEqual(board["groups"][0]["openSlots"], rules["requirements"]["perGroup"])
        edit = {**body, "id": saved["id"], "altSpecKeys": ["druid-guardian"]}
        self.api("signups", edit, link=editor)
        self.assertEqual(self.member_events()[0]["grouping"], board)
        self.api("signups", {**edit, "role": "tank"}, link=editor, status=400)

    def test_alternate_specs_must_be_distinct_and_match_edition_and_class(self):
        event_id = self.create()
        join = self.member_link
        body = {**self.person, "eventId": event_id, "classKey": "rogue", "specKey": "rogue-assassination",
                "role": "dps"}
        for bad in (None, {}, "rogue-outlaw", [1], [None], [{}], [["rogue-subtlety"]], ["rogue-combat"],
                    ["rogue-assassination"], ["rogue-subtlety", "rogue-subtlety"], ["mage-fire"], ["unknown"]):
            with self.subTest(bad=bad):
                self.api("signups", {**body, "altSpecKeys": bad}, link=join, status=400)
        self.assertFalse(self.member_events()[0]["signups"])
        saved = self.api("signups", {**body, "altSpecKeys": ["rogue-outlaw"]}, link=join)["signup"]
        switch = {"id": event_id, "edition": "classic"}
        self.api("admin/events", switch, admin=True, status=409)
        clear = {**body, "id": saved["id"], "altSpecKeys": []}
        owner = {"link": join, "token": saved["token"]}
        self.assertEqual(self.api("signups", clear, **owner)["signup"]["altSpecKeys"], [])
        self.api("admin/events", switch, admin=True)
        self.api("signups", {**clear, "altSpecKeys": ["rogue-outlaw"]}, status=400, **owner)
        self.api("signups", {**clear, "altSpecKeys": ["rogue-combat"]}, **owner)

    def test_legacy_alternate_spec_defaults_and_omitted_updates(self):
        event_id = self.create()
        body = {**self.person, "eventId": event_id}
        saved = self.api("signups", body, link=self.member_link)["signup"]
        self.assertEqual(saved["altSpecKeys"], [])
        with store._edit(event_id) as event:
            del event["signups"][0]["altSpecKeys"]
        self.assertEqual(self.member_events()[0]["signups"][0]["altSpecKeys"], [])

        def edit(**changes):
            payload = {**body, "id": saved["id"], **changes}
            return self.api("signups", payload, link=self.member_link, token=saved["token"])["signup"]["altSpecKeys"]

        alts = ["shaman-elemental", "shaman-enhancement"]
        self.assertEqual(edit(altSpecKeys=alts), alts)
        self.assertEqual(edit(note="改备注"), alts)
        self.assertEqual(edit(specKey="shaman-elemental", role="dps"), ["shaman-enhancement"])
        self.assertEqual(edit(classKey="druid", specKey="druid-restoration"), [])

    def test_browser_loads_the_same_edition_data_as_the_server(self):
        data = self.api("game-data")
        conn = HTTPConnection(*self.http.server_address, timeout=10)
        self.addCleanup(conn.close)
        for path in ("/", "/rules.js", "/teams.css?v=7", "/game-data.json"):
            conn.request("GET", path)
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader("Cache-Control"), "no-cache")
            raw = response.read()
            if path == "/game-data.json":
                self.assertEqual(json.loads(raw), data)

    def test_expired_invitation_illustration_is_available(self):
        conn = HTTPConnection(*self.http.server_address, timeout=10)
        self.addCleanup(conn.close)
        conn.request("GET", "/assets/lost-invitation.png")
        response = conn.getresponse()
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader("Content-Type"), "image/png")
        self.assertEqual(response.read()[:8], b"\x89PNG\r\n\x1a\n")

    def test_mobile_styles_and_imported_modules_use_the_same_release(self):
        # Browser module imports do not inherit the entry script's query string.
        public = Path(__file__).parent / "public"
        html = (public / "index.html").read_text(encoding="utf-8")
        assets = re.findall(r'(?:href|src)="/([^"]+\.(?:js|css)(?:\?[^"]*)?)"', html)
        for script in public.glob("*.js"):
            assets.extend(re.findall(r"""from\s+['"]\./([^'"]+\.js(?:\?[^'"]*)?)['"]""",
                                     script.read_text(encoding="utf-8")))
        names = {asset.partition("?")[0] for asset in assets}
        self.assertTrue({"app.js", "teams.js", "players.js", "team-drag.js", "players.css",
                         "guilds.js", "guilds.css"} <= names)
        release = {asset.partition("?")[2] for asset in assets}
        self.assertEqual(len(release), 1, assets)
        self.assertRegex(release.pop(), r"^v=\d+$")
        for name in names:
            self.assertTrue((public / name).is_file(), name)

    def test_infinite_classes_apply_to_signups_requirements_and_edition_changes(self):
        editions = self.api("game-data")["editions"]
        allowed = {"warrior", "paladin", "hunter", "rogue", "priest", "shaman", "mage", "warlock", "druid"}
        self.assertCountEqual(editions["classic"]["classKeys"], allowed)
        self.assertEqual(set(editions["classic"]["specs"]), allowed)
        excluded = {"deathknight", "monk", "demonhunter", "evoker"}
        self.assertEqual(set(editions["retail"]["classKeys"]), allowed | excluded)
        classic = self.create(edition="classic")
        retail = self.create()
        for cls in excluded:
            spec = editions["retail"]["specs"][cls][0]
            person = {"name": cls, "classKey": cls, "specKey": spec["key"],
                      "role": spec["role"], "status": "yes"}
            self.api("signups", {**person, "eventId": classic}, admin=True, status=400)
            self.api("signups", {**person, "eventId": retail}, admin=True)
            for entry in (cls, ["mage", cls]):
                rules = {"requirements": {"mandatoryClasses": [entry]}}
                self.api("admin/events", {"id": classic, "grouping": rules}, admin=True, status=400)
        self.api("admin/events", {"id": retail, "edition": "classic"}, admin=True, status=409)

    def test_choice_requirements_roundtrip_with_manual_and_automatic_groups(self):
        choice = ["paladin", "shaman"]
        requirements = {"mandatoryClasses": ["shaman", choice, choice]}
        event_id = self.create(edition="classic", grouping={"requirements": requirements})
        editor = self.issue(event_id, "edit")
        ids = []
        for i, (cls, spec, role) in enumerate([("shaman", "restoration", "healer"),
                                                ("paladin", "protection", "tank"),
                                                ("shaman", "elemental", "dps")]):
            person = {"eventId": event_id, "name": str(i), "classKey": cls,
                      "specKey": f"{cls}-{spec}", "role": role, "status": "yes"}
            ids.append(self.api("signups", person, link=editor)["signup"]["id"])
        board = self.api("admin/auto-group", {"eventId": event_id}, link=editor)["event"]["grouping"]
        self.assertEqual(board["groups"][0]["mandatoryMissing"], [])
        self.assertEqual(board["requirements"]["mandatoryClasses"], ["shaman", choice, choice])
        groups = [{"id": "g1", "signupIds": ids[:1]}]
        self.api("admin/groups", {"eventId": event_id, "groups": groups}, link=editor)
        board = self.member_events()[0]["grouping"]
        self.assertEqual(board["deficits"][0]["missingClasses"], [choice, choice])
        updated = {"requirements": {"mandatoryClasses": [choice]}}
        saved = self.api("admin/events", {"id": event_id, "grouping": updated}, link=editor)
        group = saved["event"]["grouping"]["groups"][0]
        self.assertEqual(group["mandatoryMissing"], [])
        self.assertEqual([r["signupId"] for r in group["assignments"]], ids[:1])

    def test_invalid_choice_requirements_do_not_replace_saved_rules(self):
        event_id = self.create(edition="classic")
        original = self.member_events()[0]["grouping"]
        for invalid in (None, {}, "mage", [None], [{}], [[]], [["mage"]], [["mage", "mage"]],
                        [["mage", 4]], [["hunter", ["mage"]]], [["mage", "other"]],
                        [["shaman", "paladin"]] * 10 + ["mage"]):
            with self.subTest(invalid=invalid):
                self.api("admin/auto-group", {"eventId": event_id, "requirements": {
                    "mandatoryClasses": invalid}}, admin=True, status=400)
        self.assertEqual(self.member_events()[0]["grouping"], original)

    def test_admin_auth_calendar_and_deletion(self):
        self.api("admin/events", self.event, status=403)
        self.api("admin/login", {"secret": "wrong"}, status=403)
        first = self.create()
        second = self.create(title="第二车")
        self.assertNotEqual(first, second)
        self.assertFalse(self.api("document")["isAdmin"])
        self.assertTrue(self.api("document", admin=True)["isAdmin"])
        self.api("admin/events", {**self.event, "date": "2026-02-29"}, admin=True, status=400)
        self.api("admin/events", self.event, admin=True, origin="https://other.invalid", status=403)
        self.api("admin/events/" + first, method="DELETE", status=403)
        self.api("admin/events/" + first, method="DELETE", admin=True)
        self.assertEqual([e["id"] for e in self.api("document", admin=True)["events"]], [second])
        self.api("admin/logout", {}, admin=True)
        self.api("admin/events", self.event, admin=True, status=403)

    def test_guest_ownership_late_notes_and_closed_event(self):
        event_id = self.create(edition="classic")
        link = self.member_link
        body = {**self.person, "eventId": event_id, "status": "late"}
        self.api("signups", body, link=link, status=400)
        body["note"] = "约 20:20 到"
        self.api("signups", {**body, "classKey": "evoker"}, link=link, status=400)
        self.api("signups", {**body, "classKey": "mage"}, link=link, status=400)
        signup = self.api("signups", body, link=link)["signup"]
        self.api("signups", body, link=link, status=409)
        body.update(id=signup["id"], name="月光")
        token = signup["token"]
        delete_path = f"signups/{signup['id']}?eventId={event_id}"
        self.api("signups", body, status=403)
        self.api("signups", body, link=link, status=403)
        self.api(delete_path, method="DELETE", link=link, token="wrong", status=403)
        self.api("signups", body, link=link, token=token)
        self.api("admin/events", {"id": event_id, "open": False}, admin=True)
        self.api("signups", body, link=link, token=token, status=409)
        self.api("signups", {**self.person, "eventId": event_id}, link=link, status=409)
        self.api(delete_path, method="DELETE", link=link, token=token, status=409)
        self.api("admin/events", {"id": event_id, "open": True}, admin=True)
        self.api(delete_path, method="DELETE", link=link, token=token)
        self.assertFalse(self.member_events()[0]["signups"])

    def test_per_event_grouping_and_reconciliation(self):
        first, second = self.create(), self.create()
        signup = self.api("signups", {**self.person, "eventId": first}, link=self.member_link)["signup"]
        self.api("signups", {**self.person, "eventId": second}, link=self.member_link)
        self.api("admin/auto-group", {"eventId": first}, status=403)
        self.api("admin/auto-group", {"eventId": first, "mode": 20, "groupCount": 2}, admin=True)
        order = [{"id": "g1", "signupIds": []}, {"id": "g2", "signupIds": [signup["id"]]}]
        self.api("admin/groups", {"eventId": first, "groups": order}, admin=True)
        doc = self.api("document", link=self.member_link)
        self.assertNotIn("token", json.dumps(doc).lower())
        self.assertNotIn(signup["token"], json.dumps(doc))
        board = doc["events"][0]["grouping"]
        self.assertEqual(board["groups"][1]["assignments"][0]["signupId"], signup["id"])
        self.assertEqual(board["groups"][1]["openSlots"]["healer"], 3)
        self.assertFalse(doc["events"][1]["grouping"]["groups"])
        self.api("signups", {**self.person, "eventId": first, "id": signup["id"], "status": "no"},
                 link=self.member_link, token=signup["token"])
        board = self.member_events()[0]["grouping"]
        self.assertFalse(board["groups"][1]["assignments"])
        self.assertEqual(board["groups"][1]["openSlots"]["healer"], 4)
        self.api("admin/groups", {"eventId": first, "groups": order}, admin=True, status=400)

    def test_manual_bench_order_survives_changes_without_reordering_signups(self):
        event_id = self.create()
        editor = self.issue(event_id, "edit")
        join = self.member_link
        body = {**self.person, "eventId": event_id}

        def register(name):
            return self.api("signups", {**body, "name": name}, link=join)["signup"]["id"]

        def bench():
            board = self.member_events()[0]["grouping"]
            return [row["signupId"] for row in board["unassigned"]]

        a, b, c, d = [register(name) for name in "甲乙丙丁"]
        order = {"eventId": event_id, "groups": [{"id": "g1", "signupIds": [c, b]}]}
        self.api("admin/groups", {**order, "reserveIds": [d, a]}, link=editor)
        self.assertEqual(bench(), [d, a])
        extra = register("新增")
        self.assertEqual(bench(), [d, a, extra])
        # A drag that started before the additional signup must not lose it.
        self.api("admin/groups", {**order, "reserveIds": [a, d]}, link=editor)
        self.assertEqual(bench(), [a, d, extra])
        self.api("admin/groups", {**order, "reserveIds": [d, a, extra]}, link=editor)
        self.api("admin/groups", order, admin=True)
        self.api("signups", {**body, "id": d, "name": "改名"}, link=editor)
        self.assertEqual(bench(), [d, a, extra])
        rules = {"requirements": {"perGroup": {"tank": 0, "healer": 1, "dps": 0}}}
        event = self.api("admin/events", {"id": event_id, "grouping": rules}, link=editor)["event"]
        self.assertEqual(event["grouping"]["unassigned"][0]["name"], "改名")
        self.assertEqual(bench(), [d, a, extra, b])
        self.assertEqual([s["id"] for s in event["signups"]], [a, b, c, d, extra])
        self.api("signups", {**body, "id": a, "status": "no"}, link=editor)
        self.assertEqual(bench(), [d, extra, b])
        self.api(f"signups/{extra}?eventId={event_id}", method="DELETE", link=editor)
        self.assertEqual(bench(), [d, b])
        grouped = self.api("admin/auto-group", {"eventId": event_id}, link=editor)["event"]
        self.assertEqual(grouped["grouping"]["groups"][0]["assignments"][0]["signupId"], b)

    def test_invalid_bench_order_is_rejected_atomically(self):
        event_id = self.create()
        editor = self.issue(event_id, "edit")
        ids = [self.api("signups", {**self.person, "eventId": event_id, "name": name, "status": status},
                        link=editor)["signup"]["id"] for name, status in (("甲", "yes"), ("乙", "yes"), ("丙", "no"))]
        a, b, absent = ids
        original = self.member_events()[0]["grouping"]
        for invalid in (None, b, {}, [None], [{}], [""], ["unknown"], [a], [b, b], [absent]):
            with self.subTest(invalid=invalid):
                self.api("admin/groups", {"eventId": event_id, "groups": [{"id": "g1", "signupIds": [a]}],
                                          "reserveIds": invalid}, link=editor, status=400)
        self.assertEqual(self.member_events()[0]["grouping"], original)

    def test_difficulty_and_capacity_follow_edition(self):
        event_id = self.create(grouping={"mode": 10})
        event = self.member_events()[0]
        self.assertEqual(event["difficulty"], "normal")
        self.assertEqual(event["grouping"]["mode"], 20)
        self.assertEqual(event["grouping"]["requirements"]["perGroup"],
                         {"tank": 2, "healer": 4, "dps": 14})
        editor = self.issue(event_id, "edit")

        def save(status=200, **patch):
            return self.api("admin/events", {"id": event_id, **patch}, link=editor, status=status)

        save(difficulty="legendary", status=400)
        save(difficulty=10, status=400)
        for dps, status in ((0, 400), (1, 200), (30, 200), (31, 400)):
            per_group = {"tank": 0, "healer": 0, "dps": dps}
            save(grouping={"requirements": {"perGroup": per_group}}, status=status)
        classic = save(edition="classic", grouping={"mode": 10})["event"]
        self.assertIsNone(classic["difficulty"])
        self.assertEqual(classic["grouping"]["mode"], 10)
        save(grouping={"mode": 15}, status=400)
        save(grouping={"mode": 10, "requirements": {"perGroup": {"tank": 2, "healer": 4, "dps": 14}}},
             status=400)
        classic = save(grouping={"mode": 20}, difficulty="heroic")["event"]
        self.assertIsNone(classic["difficulty"])
        self.assertEqual(classic["grouping"]["mode"], 20)
        self.assertEqual(save(edition="retail")["event"]["difficulty"], "normal")

    def test_editor_uses_saved_rules_after_difficulty_change(self):
        event_id = self.create(difficulty="heroic")
        join = self.member_link
        editor = self.issue(event_id, "edit")
        roles = {"tank": 2, "healer": 3, "dps": 10}
        requirements = {"perGroup": roles, "mandatoryClasses": ["shaman", "mage"]}
        update = {"id": event_id, "grouping": {"groupCount": 2, "requirements": requirements}}
        self.api("admin/events", update, link=join, status=403)
        self.api("admin/events", update, link=editor)
        for n in range(4):
            self.api("signups", {**self.person, "eventId": event_id, "name": f"萨满{n}"}, link=join)
        self.api("admin/events", {"id": event_id, "open": False}, admin=True)
        self.api("admin/auto-group", {"eventId": event_id}, link=join, status=403)
        board = self.api("admin/auto-group", {"eventId": event_id}, link=editor)["event"]["grouping"]
        self.assertEqual(board["requirements"], requirements)
        self.assertEqual(board["mode"], 15)
        a, b = board["groups"]
        self.assertEqual([len(g["assignments"]) for g in (a, b)], [3, 1])
        self.assertEqual(a["mandatoryMissing"], ["mage"])
        self.assertEqual(b["openSlots"], {"tank": 2, "healer": 2, "dps": 10})
        change = {"id": event_id, "difficulty": "mythic", "title": "新安排"}
        self.api("admin/events", change, link=join, status=403)
        event = self.api("admin/events", change, link=editor)["event"]
        self.assertEqual(event["difficulty"], "mythic")
        self.assertEqual(event["grouping"], board)
        self.assertEqual(self.api("admin/auto-group", {"eventId": event_id}, admin=True)["event"]["grouping"],
                         board)

    def test_save_rules_preserves_manual_placements_and_benches_overflow(self):
        event_id = self.create()
        editor = self.issue(event_id, "edit")
        ids = [self.api("signups", {**self.person, "eventId": event_id, "name": f"成员{n}"},
                        link=editor)["signup"]["id"] for n in range(4)]
        self.api("admin/auto-group", {"eventId": event_id, "groupCount": 2}, link=editor)
        order = [{"id": "g1", "signupIds": ids[3:0:-1]}, {"id": "g2", "signupIds": ids[:1]}]
        self.api("admin/groups", {"eventId": event_id, "groups": order}, link=editor)
        rules = {"groupCount": 1, "requirements": {
            "perGroup": {"tank": 0, "healer": 2, "dps": 0}, "mandatoryClasses": ["mage"]}}
        event = self.api("admin/events", {"id": event_id, "grouping": rules}, link=editor)["event"]
        board = event["grouping"]
        self.assertEqual(len(board["groups"]), 1)
        first = board["groups"][0]
        self.assertEqual([m["signupId"] for m in first["assignments"]], [ids[3], ids[2]])
        self.assertEqual(first["mandatoryMissing"], ["mage"])
        self.assertCountEqual([m["signupId"] for m in board["unassigned"]], ids[:2])
        update = {"id": event_id, "grouping": {"groupCount": 3}}
        expanded = self.api("admin/events", update, admin=True)["event"]["grouping"]
        self.assertEqual(len(expanded["groups"]), 3)
        self.assertEqual(expanded["groups"][0], first)
        self.assertEqual(expanded["unassigned"], board["unassigned"])

    def test_legacy_difficulty_inference_preserves_links_and_members(self):
        for title, difficulty in (("史诗开荒", "mythic"), ("英雄速通", "heroic"), ("装备团", "normal")):
            per_group = {"tank": 2, "healer": 2, "dps": 6}
            event_id = self.create(title=title, grouping={"requirements": {"perGroup": per_group}})
            editor = self.issue(event_id, "edit")
            body = {**self.person, "eventId": event_id}
            member = self.api("signups", body, link=self.member_link)["signup"]
            self.api("admin/auto-group", {"eventId": event_id}, link=editor)
            with store._edit(event_id) as old:
                del old["difficulty"]
                old["grouping"]["groups"][0]["name"] = "10人 1 团"
                old["grouping"]["deficits"][0]["groupName"] = "10人 1 团"
            doc = self.api("document", link=editor)
            self.assertEqual(doc["access"], {"eventId": event_id, "kind": "edit"})
            event = next(e for e in doc["events"] if e["id"] == event_id)
            self.assertEqual(event["difficulty"], difficulty)
            self.assertEqual(event["grouping"]["mode"], 10)
            self.assertEqual(event["grouping"]["groups"][0]["name"], "第 1 团")
            self.assertEqual(event["grouping"]["deficits"][0]["groupName"], "第 1 团")
            self.assertEqual(event["grouping"]["groups"][0]["assignments"][0]["signupId"], member["id"])
            saved = self.api("admin/events", {"id": event_id, "title": "更改名称"}, link=editor)["event"]
            self.assertEqual(saved["difficulty"], difficulty)
            self.assertEqual(saved["grouping"], event["grouping"])
            self.api("signups", {**body, "id": member["id"], "note": "位置已确认"},
                     link=self.member_link, token=member["token"])

    def test_simultaneous_signups_are_preserved(self):
        event_id = self.create()
        link = self.member_link

        def register(i):
            return self.api("signups", {**self.person, "name": f"队员{i}", "eventId": event_id}, link=link)

        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            list(pool.map(register, range(12)))
        self.assertEqual(len(self.member_events()[0]["signups"]), 12)


if __name__ == "__main__":
    unittest.main()
