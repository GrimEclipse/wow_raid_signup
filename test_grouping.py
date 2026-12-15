"""Run with python -m unittest test_grouping."""
import unittest

from grouping import auto_assign_groups, manual_assign_groups


def player(name, role="dps", cls="mage", status="yes"):
    return {"id": name, "name": name, "role": role, "classKey": cls,
            "status": status, "token": "secret", "note": "remarks"}


def rules(tank=2, healer=2, dps=6, required=()):
    return {"perGroup": dict(tank=tank, healer=healer, dps=dps),
            "mandatoryClasses": list(required)}


class RaidGroupingTests(unittest.TestCase):
    def test_sequential_fill_and_late_signup(self):
        rows = [player("absent", status="no"), player("late", status="late")]
        rows += [player(str(i)) for i in range(7)]
        board = auto_assign_groups(signups=rows, group_count=2, requirement=rules())
        first, second = board["groups"]
        self.assertEqual([m["name"] for m in first["assignments"]], ["late", "0", "1", "2", "3", "4"])
        self.assertEqual([m["name"] for m in second["assignments"]], ["5", "6"])
        self.assertEqual(board["deficits"][1]["openRoles"], {"tank": 2, "healer": 2, "dps": 4})
        self.assertEqual(board["unassigned"], [])
        self.assertNotIn("secret", str(board))

    def test_reroute_flexible_class_to_preserve_the_only_healer_slot(self):
        rows = [player("A", "healer", "druid"), player("B", "tank", "druid"),
                player("C", "healer", "shaman")]
        board = auto_assign_groups(signups=rows, group_count=1,
                                   requirement=rules(1, 1, 8, ["druid", "shaman"]))
        self.assertEqual(board["deficits"][0]["missingClasses"], [])
        self.assertEqual([m["name"] for m in board["unassigned"]], ["A"])
        self.assertNotIn("secret", str(board))

    def test_repeated_class_requests_and_future_teams(self):
        rows = [player(str(i), cls="shaman") for i in range(3)] + [player(str(i)) for i in range(3, 13)]
        board = auto_assign_groups(signups=rows, group_count=2,
                                   requirement=rules(required=["shaman", "shaman"]))
        a, b = board["groups"]
        self.assertEqual(a["classKeys"].count("shaman"), 2)
        self.assertEqual(b["classKeys"].count("shaman"), 1)
        self.assertEqual(b["mandatoryMissing"], ["shaman"])
        self.assertEqual(board["unassigned"][0]["name"], "12")

    def test_coordinate_classes_across_teams_without_changing_specs(self):
        # Reserving the bear and elemental shaman for g1 would leave both
        # remaining required players competing for the only healer seat in g2.
        rows = [player("bear", "tank", "druid"), player("ele", "dps", "shaman"),
                player("tree", "healer", "druid"), player("resto", "healer", "shaman"),
                player("shield", "tank", "warrior"), player("fire")]
        board = auto_assign_groups(signups=rows, group_count=2,
                                   requirement=rules(1, 1, 1, ["druid", "shaman"]))
        self.assertEqual(board["deficits"], [])
        self.assertEqual(board["unassigned"], [])
        fixed_roles = {r["id"]: r["role"] for r in rows}
        for number, team in enumerate(board["groups"], 1):
            self.assertEqual(team["name"], f"第 {number} 团")
            self.assertEqual(team["roleCounts"], dict(tank=1, healer=1, dps=1))
            self.assertIn("druid", team["classKeys"])
            self.assertIn("shaman", team["classKeys"])
            for person in team["assignments"]:
                self.assertEqual(person["role"], fixed_roles[person["signupId"]])

    def test_shortage_does_not_even_out_or_fill_other_roles_with_dps(self):
        rows = [player("A", "tank", "druid"), player("B", "tank", "warrior"),
                player("C", "tank", "druid"), player("out", "healer", "priest", "no"),
                player("D", "healer", "shaman", "late"), player("E", "healer", "priest")]
        rows.extend(player(str(n)) for n in range(17))
        board = auto_assign_groups(signups=rows, group_count=2,
                                   requirement=rules(2, 2, 7, ["shaman", "druid"]))
        a, b = board["groups"]
        self.assertEqual(a["roleCounts"], dict(tank=2, healer=2, dps=7))
        self.assertEqual(b["roleCounts"], dict(tank=1, healer=0, dps=7))
        self.assertEqual(board["deficits"], [
            {"groupId": "g2", "groupName": "第 2 团", "openRoles": {"tank": 1, "healer": 2},
             "missingClasses": ["shaman"]}])
        self.assertEqual([r["name"] for r in board["unassigned"]], ["14", "15", "16"])

    def test_partial_last_team_keeps_its_only_feasible_pair_of_classes(self):
        rows = [player("arms", cls="warrior"), player("fury", cls="warrior"),
                player("tree", "healer", "druid"), player("shield", "tank", "paladin"),
                player("bear", "tank", "druid"), player("holy", "healer", "paladin"),
                player("protection", "tank", "warrior")]
        board = auto_assign_groups(signups=rows, group_count=2,
                                   requirement=rules(2, 1, 2, ["druid", "warrior"]))
        first, last = board["groups"]
        self.assertEqual(first["roleCounts"], dict(tank=2, healer=1, dps=2))
        self.assertEqual(first["mandatoryMissing"], [])
        self.assertEqual(last["mandatoryMissing"], [])
        self.assertEqual([r["name"] for r in last["assignments"]], ["protection", "tree"])
        self.assertEqual(last["openSlots"], dict(tank=1, healer=0, dps=2))

    def test_alternative_uses_one_seat_and_signup_order(self):
        rows = [player("absent", cls="paladin", status="no"),
                player("early", cls="shaman", status="late"), player("later", cls="paladin")]
        board = auto_assign_groups(signups=rows, group_count=1,
                                   requirement=rules(0, 0, 1, [["paladin", "shaman"]]))
        self.assertEqual(board["deficits"], [])
        self.assertEqual(board["groups"][0]["classKeys"], ["shaman"])
        self.assertEqual([r["name"] for r in board["unassigned"]], ["later"])

    def test_fixed_and_repeated_alternatives_need_distinct_players(self):
        choice = ["shaman", "paladin"]
        req = rules(0, 0, 3, [choice, choice, "shaman"])
        rows = [player("one", cls="shaman"), player("two", cls="paladin"), player("three")]
        for ids, expected in [(["one"], [choice, choice]), (["one", "two", "three"], [choice])]:
            with self.subTest(ids=ids):
                board = manual_assign_groups(signups=rows, group_count=1, requirement=req,
                                             groups=[{"id": "g1", "signupIds": ids}])
                self.assertEqual(board["groups"][0]["mandatoryMissing"], expected)
                self.assertEqual(board["deficits"][0]["missingClasses"], expected)

    def test_overlapping_choices_reroute_in_auto_and_manual(self):
        rows = [player("early", "healer", "shaman"), player("next", "tank", "paladin"),
                player("other", "healer", "druid")]
        req = rules(1, 1, 0, [["shaman", "paladin"], ["shaman", "priest"]])
        board = auto_assign_groups(signups=rows, group_count=1, requirement=req)
        self.assertEqual(board["deficits"], [])
        self.assertEqual([r["name"] for r in board["unassigned"]], ["other"])
        moved = manual_assign_groups(signups=rows, group_count=1, requirement=req,
                                     groups=[{"id": "g1", "signupIds": ["early", "next"]}])
        self.assertEqual(moved["deficits"], [])

    def test_alternatives_preserve_later_fixed_class_and_role_quotas(self):
        rows = [player("one", cls="shaman"), player("two", cls="shaman"),
                player("three", cls="paladin"), player("four")]
        choice = ["shaman", "paladin"]
        board = auto_assign_groups(signups=rows, group_count=2,
                                   requirement=rules(0, 0, 2, [choice, "shaman"]))
        self.assertEqual([g["mandatoryMissing"] for g in board["groups"]], [[], [choice]])
        rows[3] = player("four", cls="paladin")
        board = auto_assign_groups(signups=rows, group_count=2,
                                   requirement=rules(0, 0, 2, [choice, "shaman"]))
        self.assertEqual(board["deficits"], [])
        for team in board["groups"]:
            self.assertCountEqual(team["classKeys"], ["shaman", "paladin"])

    def test_custom_twenty_person_team(self):
        rows = [player(str(i), "healer", "priest") for i in range(7)]
        board = auto_assign_groups(signups=rows, group_count=1, requirement=rules(2, 5, 13))
        self.assertEqual(board["groups"][0]["roleCounts"]["healer"], 5)
        self.assertEqual(board["deficits"][0]["openRoles"], {"tank": 2, "dps": 13})

    def test_swap_then_rsvp_change(self):
        rows = [player("A"), player("B", "healer", "shaman")]
        board = manual_assign_groups(signups=rows, group_count=2, requirement=rules(required=["shaman"]),
                                     groups=[{"id": "g1", "signupIds": ["B"]},
                                             {"id": "g2", "signupIds": ["A"]}])
        self.assertEqual(board["groups"][0]["mandatoryMissing"], [])
        rows[1]["status"] = "no"
        rows[0]["name"] = "new name"
        updated = manual_assign_groups(signups=rows, group_count=2, requirement=rules(required=["shaman"]),
                                       groups=board["groups"], strict=False)
        self.assertEqual(updated["groups"][0]["mandatoryMissing"], ["shaman"])
        self.assertEqual(updated["groups"][1]["assignments"][0]["name"], "new name")
        self.assertEqual(updated["unassigned"], [])

    def test_invalid_manual_changes(self):
        rows = [player(str(i)) for i in range(11)] + [player("absent", status="no")]
        for ids in (None, "0", [None], [{}], ["absent"], ["unknown"], ["0", "0"],
                    [str(i) for i in range(11)]):
            with self.subTest(ids=ids), self.assertRaises(ValueError):
                manual_assign_groups(signups=rows, group_count=1, requirement=rules(),
                                     groups=[{"id": "g1", "signupIds": ids}])
        with self.assertRaises(ValueError):
            manual_assign_groups(signups=rows, group_count=2, requirement=rules(),
                                 groups=[{"id": "g1", "signupIds": ["0"]},
                                         {"id": "g2", "signupIds": ["0"]}])


if __name__ == "__main__":
    unittest.main()
