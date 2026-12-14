"""Automatic raid team assignment from signups and composition rules."""
from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Set, Tuple


ROLE_KEYS = ("tank", "healer", "dps")


def _role_counts(requirement: Dict[str, Any]) -> Dict[str, int]:
    per = requirement.get("perGroup") or {}
    return {
        "tank": max(0, int(per.get("tank") or 0)),
        "healer": max(0, int(per.get("healer") or 0)),
        "dps": max(0, int(per.get("dps") or 0)),
    }


def _group_capacity(counts: Dict[str, int]) -> int:
    return sum(counts.values())


def _eligible_signups(
    signups: Sequence[Dict[str, Any]],
    activity_dates: Set[str],
    attending_only: bool = True,
) -> List[Dict[str, Any]]:
    result: List[Dict[str, Any]] = []
    for row in signups:
        if attending_only:
            days = row.get("days") or {}
            ok = any(
                activity_dates
                and date in activity_dates
                and (days.get(date) or {}).get("status") in {"yes", "late"}
                for date in activity_dates
            )
            if activity_dates and not ok:
                continue
        role = str(row.get("role") or "").lower()
        if role not in ROLE_KEYS:
            continue
        result.append(row)
    return result


def _mandatory_classes(requirement: Dict[str, Any]) -> List[str]:
    raw = requirement.get("mandatoryClasses") or []
    return [str(item).lower() for item in raw if str(item).strip()]


def _empty_group(group_id: str, name: str, counts: Dict[str, int], mandatory: List[str]) -> Dict[str, Any]:
    return {
        "id": group_id,
        "name": name,
        "assignments": [],
        "roleCounts": {key: 0 for key in ROLE_KEYS},
        "classKeys": [],
        "mandatoryClasses": list(mandatory),
        "mandatoryMissing": list(mandatory),
        "openSlots": dict(counts),
    }


def auto_assign_groups(
    *,
    signups: Sequence[Dict[str, Any]],
    group_count: int,
    requirement: Dict[str, Any],
    activity_dates: Set[str],
) -> Dict[str, Any]:
    """Fill groups in order: mandatory classes, then tanks, healers, DPS."""
    counts = _role_counts(requirement)
    capacity = _group_capacity(counts)
    mandatory = _mandatory_classes(requirement)
    pool = _eligible_signups(signups, activity_dates)
    used: Set[str] = set()

    groups: List[Dict[str, Any]] = []
    for index in range(max(1, group_count)):
        groups.append(_empty_group(f"g{index + 1}", f"{capacity}人 {index + 1} 团", counts, mandatory))

    def take(predicate, group: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        for candidate in pool:
            signup_id = str(candidate.get("id") or "")
            if not signup_id or signup_id in used:
                continue
            role = str(candidate.get("role") or "").lower()
            open_slots = group["openSlots"]
            if open_slots.get(role, 0) <= 0:
                continue
            if not predicate(candidate, group):
                continue
            used.add(signup_id)
            class_key = str(candidate.get("classKey") or "").lower()
            open_slots[role] = int(open_slots[role]) - 1
            group["roleCounts"][role] = int(group["roleCounts"][role]) + 1
            if class_key:
                group["classKeys"].append(class_key)
                group["mandatoryMissing"] = [
                    item for item in group["mandatoryMissing"] if item != class_key
                ]
            group["assignments"].append(
                {
                    "signupId": signup_id,
                    "role": role,
                    "name": candidate.get("name") or "",
                    "classKey": class_key,
                }
            )
            return candidate
        return None

    for group in groups:
        for class_key in mandatory:
            take(lambda row, g, ck=class_key: str(row.get("classKey") or "").lower() == ck, group)
        for role in ROLE_KEYS:
            while group["openSlots"].get(role, 0) > 0:
                if take(lambda row, g, r=role: str(row.get("role") or "").lower() == r, group) is None:
                    break

    unassigned = [row for row in pool if str(row.get("id") or "") not in used]
    deficits: List[Dict[str, Any]] = []
    for group in groups:
        missing_roles = {key: value for key, value in group["openSlots"].items() if value > 0}
        missing_classes = list(group["mandatoryMissing"])
        if missing_roles or missing_classes:
            deficits.append(
                {
                    "groupId": group["id"],
                    "groupName": group["name"],
                    "openRoles": missing_roles,
                    "missingClasses": missing_classes,
                }
            )

    return {
        "groups": groups,
        "unassigned": [
            {
                "signupId": row.get("id"),
                "name": row.get("name"),
                "classKey": row.get("classKey"),
                "role": row.get("role"),
            }
            for row in unassigned
        ],
        "deficits": deficits,
    }