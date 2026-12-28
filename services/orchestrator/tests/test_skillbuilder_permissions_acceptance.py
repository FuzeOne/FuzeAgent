"""Acceptance matrix for SkillBuilder capabilities, including tenant membership."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from auth import CurrentUser  # noqa: E402
from skillbuilder_permissions import resolve_skill_access  # noqa: E402


def _user(subject: str = "person-a", **claims) -> CurrentUser:
    return CurrentUser({"sub": subject, **claims})


@pytest.mark.parametrize("permission", ["view", "use", "edit"])
def test_person_owner_has_full_skill_capabilities(permission):
    access = resolve_skill_access(
        _user(), owner_type="person", owner_id="person-a", shares=[]
    )

    assert access.is_owner
    assert access.can_manage
    assert access.can_read_published and access.can_read_draft
    assert access.can_copy and access.can_use and access.can_edit and access.can_publish


def test_organization_membership_does_not_grant_owner_management():
    member = _user("person-a", tenantId="org-a", organizations=["org-a"])

    access = resolve_skill_access(
        member,
        owner_type="organization",
        owner_id="org-a",
        shares=[],
        is_owner_manager=False,
    )

    assert not access.can_manage
    assert not access.can_read_published
    assert not access.can_edit


def test_explicit_owner_manager_can_manage_organization_skill():
    manager = _user("person-a", tenantId="org-a", organizations=["org-a"])

    access = resolve_skill_access(
        manager,
        owner_type="organization",
        owner_id="org-a",
        shares=[],
        is_owner_manager=True,
    )

    assert access.can_manage
    assert access.can_read_draft and access.can_edit and access.can_publish


@pytest.mark.parametrize(
    ("permission", "can_publish", "can_copy", "can_use", "can_edit", "can_draft"),
    [
        ("view", False, True, False, False, False),
        ("use", False, False, True, False, False),
        ("edit", False, True, False, True, True),
        ("edit", True, True, False, True, True),
    ],
)
def test_share_permission_matrix(
    permission, can_publish, can_copy, can_use, can_edit, can_draft
):
    access = resolve_skill_access(
        _user("recipient"),
        owner_type="person",
        owner_id="owner",
        shares=[{"permission": permission, "can_publish": can_publish}],
    )

    assert access.can_read_published
    assert access.can_read_draft is can_draft
    assert access.can_copy is can_copy
    assert access.can_use is can_use
    assert access.can_edit is can_edit
    assert access.can_publish is can_publish
