"""Per-event automatic composition and validation of manually arranged teams."""
from __future__ import annotations

from collections import Counter, defaultdict, deque
from typing import Any, Dict, List, Sequence, Union

ROLE_KEYS = ("tank", "healer", "dps")
Row = Dict[str, Any]
ClassNeed = Union[str, List[str]]


def _eligible(signups: Sequence[Row], activity_dates=None) -> Dict[str, Row]:
    pool = {}
    for row in signups:
        attending = row.get("status") in ("yes", "late")
        if "status" not in row and activity_dates:
            days = row.get("days") or {}
            attending = any((days.get(d) or {}).get("status") in ("yes", "late")
                            for d in activity_dates)
        if attending and row.get("role") in ROLE_KEYS and row.get("id"):
            pool[row["id"]] = row
    return pool


def _member(row: Row) -> Row:
    # Never copy a whole signup into the public composition.
    return {"signupId": row["id"], "name": row["name"],
            "classKey": row["classKey"], "role": row["role"]}


def _describe(pool: Dict[str, Row], teams: List[List[str]], requirement: Row) -> Row:
    counts = requirement["perGroup"]
    mandatory = requirement.get("mandatoryClasses", [])
    groups, deficits = [], []
    remaining = pool.copy()
    for i, ids in enumerate(teams, 1):
        assignments = [_member(remaining.pop(sid)) for sid in ids]
        classes = [member["classKey"] for member in assignments]
        actual = Counter(member["role"] for member in assignments)
        # Manual moves may exceed an individual role quota. Count everyone
        # actually on this team, without letting a player fill two needs.
        matched = _reserve_classes({sid: pool[sid] for sid in ids}, actual, mandatory, actual)
        filled = {index for selected in matched.values() for index in selected.values()}
        missing = [need for index, need in enumerate(mandatory) if index not in filled]
        slots = {role: max(0, counts[role] - actual[role]) for role in ROLE_KEYS}
        group_id = f"g{i}"
        name = f"第 {i} 团"
        groups.append({
            "id": group_id, "name": name, "assignments": assignments,
            "roleCounts": {role: actual[role] for role in ROLE_KEYS},
            "classKeys": classes, "mandatoryClasses": list(mandatory),
            "mandatoryMissing": missing, "openSlots": slots,
        })
        if missing or any(slots.values()):
            deficits.append({
                "groupId": group_id, "groupName": name,
                "openRoles": {k: n for k, n in slots.items() if n},
                "missingClasses": missing,
            })
    return {"groups": groups, "unassigned": [_member(r) for r in remaining.values()],
            "deficits": deficits}


def _reserve_classes(pool: Dict[str, Row], slots: Row, mandatory: List[ClassNeed],
                     available: Counter) -> Dict[str, Dict[str, int]]:
    """Return role -> player -> matched requirement index, one seat per player."""
    chosen = {role: {} for role in ROLE_KEYS}
    options = [tuple(key) if isinstance(key, list) else (key,) for key in mandatory]
    candidates = {}
    for keys in dict.fromkeys(options):
        rows = [(sid, row["role"]) for sid, row in pool.items()
                if row["classKey"] in keys and slots[row["role"]]]
        # Preserve the old role preference for fixed classes. For alternatives,
        # respect signup order regardless of the order in which boxes were ticked.
        if len(keys) == 1:
            rows.sort(key=lambda pair: available[pair[1]] > slots[pair[1]])
        candidates[keys] = rows

    def reserve(index, tried, full):
        keys = options[index]
        if keys in tried:
            return False
        tried.add(keys)
        for sid, role in candidates[keys]:
            if sid not in chosen[role] and len(chosen[role]) < slots[role]:
                chosen[role][sid] = index
                return True
        # A candidate can be blocked by another requirement, or by a full
        # role. In both cases find the displaced requirement a new match first.
        for sid, role in candidates[keys]:
            taken = chosen[role]
            if sid in taken:
                if reserve(taken[sid], tried, full):
                    taken[sid] = index
                    return True
            elif role not in full:
                full.add(role)
                for other, previous in taken.items():
                    if reserve(previous, tried, full):
                        del taken[other]
                        taken[sid] = index
                        return True
        return False

    # A fixed class has priority over an overlapping alternative.
    for index in sorted(range(len(options)), key=lambda i: len(options[i])):
        reserve(index, set(), set())
    return chosen


def _seat_groups(pool: Dict[str, Row], seats: List[Row], mandatory: List[ClassNeed]) -> List[List[str]]:
    """Reserve every team's class seats before filling the ordinary seats in signup order."""
    available = Counter(row["role"] for row in pool.values())
    remaining = pool.copy()
    plans = []
    for slots in seats:
        reserved = _reserve_classes(remaining, slots, mandatory, available)
        for ids in reserved.values():
            for sid in ids:
                del remaining[sid]
        plans.append((slots, reserved))
        available.subtract(slots)

    # Assign ordinary seats only after reserving e.g. a second team's only shaman.
    by_role = {role: iter([sid for sid, row in remaining.items() if row["role"] == role])
               for role in ROLE_KEYS}
    teams = []
    for slots, reserved in plans:
        team = []
        for role in ROLE_KEYS:
            team.extend(reserved[role])
            team.extend(next(by_role[role]) for _ in range(slots[role] - len(reserved[role])))
        teams.append(team)
    return teams


def auto_assign_groups(*, signups: Sequence[Row], group_count: int,
                       requirement: Row, activity_dates=None) -> Row:
    """Fill each role in team order. Never change a player's registered role."""
    pool = _eligible(signups, activity_dates)
    available = Counter(row["role"] for row in pool.values())
    remaining = available.copy()
    per_group = requirement["perGroup"]
    seats = []
    for _ in range(group_count):
        slots = {r: min(remaining[r], per_group[r]) for r in ROLE_KEYS}
        remaining.subtract(slots)
        seats.append(slots)

    mandatory = requirement.get("mandatoryClasses", [])
    board = _describe(pool, _seat_groups(pool, seats, mandatory), requirement)
    if group_count < 2 or not any(g["mandatoryMissing"] for g in board["groups"]):
        return board

    # Local choices can strand two required healers in a later team with one
    # healer slot. Match the whole raid first, then explicitly reserve the
    # remaining seats as one filler class. With a full roster this decomposes
    # the class/role matching into identical team quotas, one round at a time.
    total = available - remaining
    chosen = _reserve_classes(pool, total, mandatory * group_count, available)
    required = {sid: index for selected in chosen.values() for sid, index in selected.items()}
    # Keep each selected player's matched need through the decomposition.
    # Reusing the actual class here could spend a flexible player twice.
    tags = [f"need-{i}" for i in range(len(mandatory))]
    # Limit filler candidates by *role* as well. Taking a surplus tank from
    # the bench here could strand a mandatory tank in the last round.
    filler = {r: total[r] - len(chosen[r]) for r in ROLE_KEYS}
    tagged = {}
    for sid, row in pool.items():
        role = row["role"]
        if sid in required:
            tagged[sid] = {"role": role, "classKey": tags[required[sid] % len(tags)]}
        elif filler[role]:
            tagged[sid] = {"role": role, "classKey": ""}
            filler[role] -= 1
    targets = tags + [""] * (sum(per_group.values()) - len(mandatory))
    alternate = _describe(pool, _seat_groups(tagged, seats, targets), requirement)

    def shortages(plan):
        return [len(g["mandatoryMissing"]) for g in plan["groups"]]

    def rank(plan):
        # For equal coverage prefer saving a fixed class for a later group
        # over consuming its last candidate for an earlier flexible slot.
        fixed = [sum(isinstance(need, str) for need in g["mandatoryMissing"])
                 for g in plan["groups"]]
        return shortages(plan), fixed

    best = min((board, alternate), key=rank)
    if seats[-1] != per_group and any(shortages(best)):
        # The last team may have very few roles available. Try matching its
        # class needs first without moving a single role slot out of earlier teams.
        for candidates, needs in ((tagged, targets), (pool, mandatory)):
            reverse = _seat_groups(candidates, seats[::-1], needs)[::-1]
            # Reissue equivalent seats in signup order, even in a reverse pass.
            queues = defaultdict(deque)
            for sid, row in pool.items():
                queues[row["classKey"], row["role"]].append(sid)
            teams = [[queues[pool[sid]["classKey"], pool[sid]["role"]].popleft()
                      for sid in ids] for ids in reverse]
            best = min((best, _describe(pool, teams, requirement)), key=rank)
            if not any(shortages(best)):
                break
    return best


def manual_assign_groups(*, signups: Sequence[Row], group_count: int, requirement: Row,
                         groups: List[Row], strict: bool = True) -> Row:
    """Recompute the full board from ids. Ineligible members drop out on RSVP edits."""
    pool = _eligible(signups)
    if not isinstance(groups, list) or len(groups) != group_count:
        raise ValueError("团队数量已变化，请刷新后重新调整。")
    teams = {f"g{i + 1}": [] for i in range(group_count)}
    seen, used = set(), set()
    for group in groups:
        gid = group.get("id") if isinstance(group, dict) else None
        if not isinstance(gid, str) or gid not in teams or gid in seen:
            raise ValueError("团队编号无效或重复。")
        seen.add(gid)
        if "signupIds" in group:
            ids = group["signupIds"]
        else:
            assignments = group.get("assignments")
            if not isinstance(assignments, list) or any(not isinstance(a, dict) for a in assignments):
                raise ValueError("请提供有效的团队成员列表。")
            ids = [a.get("signupId") for a in assignments]
        if not isinstance(ids, list) or any(not isinstance(sid, str) or not sid for sid in ids):
            raise ValueError("请提供有效的报名编号列表。")
        for sid in ids:
            if sid not in pool:
                if strict:
                    raise ValueError("成员已请假或报名不存在，请刷新后重新调整。")
                continue
            if sid in used:
                raise ValueError("同一位成员不能重复分团。")
            used.add(sid)
            teams[gid].append(sid)
        if len(teams[gid]) > sum(requirement["perGroup"].values()):
            raise ValueError("团队人数已满，请交换成员或先移出一人。")
    return _describe(pool, list(teams.values()), requirement)
