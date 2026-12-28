from __future__ import annotations

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from services.orchestrator.auth import CurrentUser
from services.orchestrator.skillbuilder_permissions import (
    ShareGrantInput,
    SkillAccess,
    get_skill_access,
    owner_manager_granted,
    require_skill_permission,
    require_skillbuilder_enabled,
    resolve_skill_access,
)


def _user(
    sub: str = "alice",
    *,
    organizations: list[str] | None = None,
    **claims: object,
) -> CurrentUser:
    return CurrentUser({"sub": sub, "organizations": organizations or [], **claims})


def test_organization_membership_does_not_grant_owner_management() -> None:
    user = _user(organizations=["org-1"])

    access = resolve_skill_access(
        user,
        owner_type="organization",
        owner_id="org-1",
        shares=[],
        is_owner_manager=False,
    )

    assert access == SkillAccess()


def test_explicit_owner_manager_has_full_management_capabilities() -> None:
    user = _user(organizations=["org-1"])

    access = resolve_skill_access(
        user,
        owner_type="organization",
        owner_id="org-1",
        shares=[],
        is_owner_manager=True,
    )

    assert access.can_manage
    assert access.can_read_draft
    assert access.can_edit
    assert access.can_publish
    assert not access.is_owner


def test_person_owner_gets_full_access_only_for_own_skill() -> None:
    owner_access = resolve_skill_access(
        _user("alice"),
        owner_type="person",
        owner_id="alice",
        shares=[],
    )
    other_access = resolve_skill_access(
        _user("bob"),
        owner_type="person",
        owner_id="alice",
        shares=[],
    )

    assert owner_access.can_manage and owner_access.can_publish
    assert owner_access.is_owner
    assert other_access == SkillAccess()


@pytest.mark.parametrize(
    ("permission", "can_copy", "can_use", "can_edit", "can_publish", "can_read_draft"),
    [
        ("view", True, False, False, False, False),
        ("use", False, True, False, False, False),
        ("edit", True, False, True, False, True),
    ],
)
def test_person_share_capabilities(
    permission: str,
    can_copy: bool,
    can_use: bool,
    can_edit: bool,
    can_publish: bool,
    can_read_draft: bool,
) -> None:
    access = resolve_skill_access(
        _user("recipient"),
        owner_type="person",
        owner_id="owner",
        shares=[{"permission": permission, "can_publish": False}],
    )

    assert access.can_read_published
    assert access.can_copy is can_copy
    assert access.can_use is can_use
    assert access.can_edit is can_edit
    assert access.can_publish is can_publish
    assert access.can_read_draft is can_read_draft


def test_edit_share_can_publish_is_independent_and_scoped_to_edit() -> None:
    recipient = _user("recipient")
    access = resolve_skill_access(
        recipient,
        owner_type="person",
        owner_id="owner",
        shares=[{"permission": "edit", "can_publish": True}],
    )
    no_publish = resolve_skill_access(
        recipient,
        owner_type="person",
        owner_id="owner",
        shares=[{"permission": "edit", "can_publish": False}],
    )

    assert access.can_edit and access.can_publish
    assert no_publish.can_edit and not no_publish.can_publish


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("user", "expected_argument_index", "expected_target_id", "permission"),
    [
        (_user("person-1", organizations=["org-1"]), 3, "org-1", "use"),
        (_user("person-1", agent_id="agent-1"), 2, "agent-1", "view"),
    ],
)
async def test_recipient_target_matching_uses_verified_principal_ids(
    user: CurrentUser,
    expected_argument_index: int,
    expected_target_id: str,
    permission: str,
) -> None:
    class FakeConn:
        async def fetchrow(self, query: str, *args: object) -> dict[str, str]:
            assert "FROM skillbuilder_skills" in query
            return {
                "id": "90c89c75-f298-424d-89d4-0dd1d0a6bffa",
                "owner_type": "person",
                "owner_id": "owner",
                "state": "published",
            }

        async def fetch(self, query: str, *args: object) -> list[dict[str, str]]:
            assert "revoked_at IS NULL" in query
            assert expected_target_id in args[expected_argument_index]
            return [{"permission": permission, "can_publish": False}]

    access = await get_skill_access(
        FakeConn(), user, "90c89c75-f298-424d-89d4-0dd1d0a6bffa"
    )

    assert access.can_read_published
    assert access.can_use is (permission == "use")
    assert access.can_copy is (permission == "view")


def test_revoked_share_has_no_current_access() -> None:
    access = resolve_skill_access(
        _user("recipient"),
        owner_type="person",
        owner_id="owner",
        shares=[],  # database query omits revoked rows on every request
    )

    assert access == SkillAccess()


def test_share_input_rejects_public_edit_and_non_edit_publish() -> None:
    with pytest.raises(ValidationError):
        ShareGrantInput(target={"type": "public"}, permission="edit", can_publish=True)
    with pytest.raises(ValidationError):
        ShareGrantInput(
            target={"type": "person", "id": "recipient"},
            permission="view",
            can_publish=True,
        )


def test_share_input_requires_ids_for_non_public_targets() -> None:
    with pytest.raises(ValidationError):
        ShareGrantInput(target={"type": "organization"}, permission="view")


def test_permission_routes_are_default_off_and_use_backend_release_flag(
    monkeypatch,
) -> None:
    monkeypatch.delenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", raising=False)
    with pytest.raises(HTTPException) as disabled:
        require_skillbuilder_enabled()
    assert disabled.value.status_code == 503

    monkeypatch.setenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "true")
    require_skillbuilder_enabled()


@pytest.mark.asyncio
async def test_database_access_lookup_checks_active_shares_on_every_request() -> None:
    class FakeConn:
        calls: list[tuple[str, tuple[object, ...]]]

        def __init__(self) -> None:
            self.calls = []

        async def fetchrow(self, query: str, *args: object) -> dict[str, str]:
            self.calls.append((query, args))
            if "FROM skillbuilder_skills" in query:
                return {
                    "id": "90c89c75-f298-424d-89d4-0dd1d0a6bffa",
                    "owner_type": "person",
                    "owner_id": "owner",
                    "state": "published",
                }
            raise AssertionError("unexpected manager query")

        async def fetch(self, query: str, *args: object) -> list[dict[str, str]]:
            self.calls.append((query, args))
            assert "revoked_at IS NULL" in query
            return []

    conn = FakeConn()
    access = await get_skill_access(
        conn, _user("recipient"), "90c89c75-f298-424d-89d4-0dd1d0a6bffa"
    )

    assert access == SkillAccess()
    assert len(conn.calls) == 2


@pytest.mark.asyncio
async def test_direct_api_permission_denies_revoked_or_absent_grant(
    monkeypatch,
) -> None:
    async def no_access(*args: object, **kwargs: object) -> SkillAccess:
        return SkillAccess()

    monkeypatch.setattr(
        "services.orchestrator.skillbuilder_permissions.get_skill_access", no_access
    )
    with pytest.raises(HTTPException) as denied:
        await require_skill_permission(
            object(), _user("recipient"), "skill", "read_published"
        )

    assert denied.value.status_code == 404


@pytest.mark.asyncio
async def test_direct_copy_permission_allows_view_and_denies_use(monkeypatch) -> None:
    from services.orchestrator import skillbuilder_permissions as permissions

    async def access_with_copy(*args: object, **kwargs: object) -> SkillAccess:
        return SkillAccess(can_read_published=True, can_copy=True)

    async def access_with_use(*args: object, **kwargs: object) -> SkillAccess:
        return SkillAccess(can_read_published=True, can_use=True)

    monkeypatch.setattr(permissions, "get_skill_access", access_with_copy)
    await require_skill_permission(object(), _user("recipient"), "skill", "copy")

    monkeypatch.setattr(permissions, "get_skill_access", access_with_use)
    with pytest.raises(HTTPException) as denied:
        await require_skill_permission(object(), _user("recipient"), "skill", "copy")
    assert denied.value.status_code == 404


@pytest.mark.asyncio
async def test_archived_skill_is_hidden_from_recipients_but_remains_manageable_by_owner() -> (
    None
):
    class ArchivedSkillConn:
        async def fetchrow(self, query: str, *args: object) -> dict[str, str]:
            assert "skillbuilder_skills" in query
            return {
                "id": "90c89c75-f298-424d-89d4-0dd1d0a6bffa",
                "owner_type": "person",
                "owner_id": "owner",
                "state": "archived",
            }

        async def fetch(self, query: str, *args: object) -> list[dict[str, str]]:
            raise AssertionError("archived recipient lookup must stop before shares")

    conn = ArchivedSkillConn()
    owner = await get_skill_access(
        conn, _user("owner"), "90c89c75-f298-424d-89d4-0dd1d0a6bffa"
    )
    recipient = await get_skill_access(
        conn, _user("recipient"), "90c89c75-f298-424d-89d4-0dd1d0a6bffa"
    )

    assert owner.can_manage and owner.is_owner
    assert recipient == SkillAccess()


@pytest.mark.asyncio
async def test_bootstrap_manager_requires_platform_authz_not_org_membership(
    monkeypatch,
) -> None:
    from services.orchestrator import skillbuilder_permissions as permissions

    async def should_not_call_authorize(*args: object, **kwargs: object) -> bool:
        raise AssertionError("legacy membership path must not be consulted")

    monkeypatch.setattr(permissions, "platform_security_enabled", lambda: False)
    monkeypatch.setattr(permissions, "authorize", should_not_call_authorize)

    allowed = await permissions._authorize_owner_manager_bootstrap(
        None,
        _user("member", organizations=["org-1"]),
        owner_type="organization",
        owner_id="org-1",
    )

    assert not allowed


@pytest.mark.asyncio
async def test_bootstrap_manager_uses_explicit_platform_update_permission(
    monkeypatch,
) -> None:
    from services.orchestrator import skillbuilder_permissions as permissions

    calls: list[tuple[object, ...]] = []

    async def allow_update(*args: object, **kwargs: object) -> bool:
        calls.append(args)
        calls.append(tuple(sorted(kwargs.items())))
        return True

    monkeypatch.setattr(permissions, "platform_security_enabled", lambda: True)
    monkeypatch.setattr(permissions, "authorize", allow_update)

    allowed = await permissions._authorize_owner_manager_bootstrap(
        None, _user("admin"), owner_type="organization", owner_id="org-1"
    )

    assert allowed
    assert calls[0][1:3] == ("Organization", "update")
    assert dict(calls[1])["resource_key"] == "org-1"


@pytest.mark.asyncio
async def test_agent_manager_bootstrap_uses_trusted_owner_tenant(monkeypatch) -> None:
    from services.orchestrator import skillbuilder_permissions as permissions

    calls: list[tuple[object, ...]] = []

    class AgentConn:
        async def fetchval(self, query: str, agent_id: str) -> str:
            assert "FROM agents a JOIN teams t" in query
            assert agent_id == "agent-1"
            return "owner-tenant"

    async def allow_update(*args: object, **kwargs: object) -> bool:
        calls.append(args)
        calls.append(tuple(sorted(kwargs.items())))
        return True

    monkeypatch.setattr(permissions, "platform_security_enabled", lambda: True)
    monkeypatch.setattr(permissions, "authorize", allow_update)

    allowed = await permissions._authorize_owner_manager_bootstrap(
        AgentConn(),
        _user("manager", tenant_id="manager-tenant"),
        owner_type="agent",
        owner_id="agent-1",
    )

    assert allowed
    assert calls[0][1:3] == ("Agent", "update")
    assert dict(calls[1])["tenant"] == "owner-tenant"
    assert dict(calls[1])["resource_key"] == "agent-1"


@pytest.mark.asyncio
async def test_agent_manager_bootstrap_denies_wrong_owner_tenant_authority(
    monkeypatch,
) -> None:
    from services.orchestrator import skillbuilder_permissions as permissions

    class AgentConn:
        async def fetchval(self, query: str, agent_id: str) -> str:
            return "owner-tenant"

    async def deny_update(*args: object, **kwargs: object) -> bool:
        assert kwargs["tenant"] == "owner-tenant"
        return False

    monkeypatch.setattr(permissions, "platform_security_enabled", lambda: True)
    monkeypatch.setattr(permissions, "authorize", deny_update)

    allowed = await permissions._authorize_owner_manager_bootstrap(
        AgentConn(),
        _user("manager", tenant_id="manager-tenant"),
        owner_type="agent",
        owner_id="agent-1",
    )

    assert not allowed


@pytest.mark.asyncio
async def test_missing_manager_mapping_fails_closed_as_service_unavailable() -> None:
    class MissingGrantTable:
        async def fetchrow(self, query: str, *args: object) -> None:
            raise RuntimeError("grant table unavailable")

    with pytest.raises(HTTPException) as denied:
        await owner_manager_granted(
            MissingGrantTable(),
            owner_type="organization",
            owner_id="org-1",
            manager_user_id="member",
        )

    assert denied.value.status_code == 503


@pytest.mark.asyncio
async def test_org_membership_alone_does_not_pass_database_manager_check() -> None:
    class OrganizationSkillConn:
        async def fetchrow(self, query: str, *args: object) -> object:
            if "FROM skillbuilder_skills" in query:
                return {
                    "id": "90c89c75-f298-424d-89d4-0dd1d0a6bffa",
                    "owner_type": "organization",
                    "owner_id": "org-1",
                    "state": "published",
                }
            assert "FROM skill_owner_managers" in query
            assert args == ("organization", "org-1", "member")
            return None

        async def fetch(self, query: str, *args: object) -> list[object]:
            assert "target_type = 'organization'" in query
            return []

    access = await get_skill_access(
        OrganizationSkillConn(),
        _user("member", organizations=["org-1"]),
        "90c89c75-f298-424d-89d4-0dd1d0a6bffa",
    )

    assert access == SkillAccess()


@pytest.mark.asyncio
async def test_shared_list_excludes_public_listing_and_archived_skills() -> None:
    from services.orchestrator.skillbuilder_permissions import list_shared_skill_ids

    class SharedListConn:
        async def fetch(self, query: str, *args: object) -> list[dict[str, str]]:
            assert "target_type = 'public'" not in query
            assert "s.state NOT IN ('archived', 'deleted')" in query
            assert "sh.permission = 'edit'" in query
            return [{"id": "shared-skill"}]

    result = await list_shared_skill_ids(
        SharedListConn(), _user("recipient", organizations=["org-1"])
    )

    assert result == ["shared-skill"]
