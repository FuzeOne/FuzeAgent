"""Explicit manager grants and runtime authorization for SkillBuilder.

All checks are performed against the current database state. In particular, a
verified organization membership claim is a recipient-matching signal only; it
never grants management of an organization-owned skill.
"""

from __future__ import annotations

import os
from collections.abc import Iterable
from dataclasses import dataclass
from enum import Enum
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, model_validator

try:
    from .auth import (
        ACTION_UPDATE,
        RESOURCE_AGENT,
        RESOURCE_ORGANIZATION,
        CurrentUser,
        authorize,
        platform_security_enabled,
        require_user,
    )
    from .database import get_db_connection
except ImportError:  # pragma: no cover - standalone orchestrator import mode
    from auth import (  # type: ignore[no-redef]
        ACTION_UPDATE,
        RESOURCE_AGENT,
        RESOURCE_ORGANIZATION,
        CurrentUser,
        authorize,
        platform_security_enabled,
        require_user,
    )
    from database import get_db_connection  # type: ignore[no-redef]


FLAG_KEY = "fuzeagent.skill-builder.enabled"


def require_skillbuilder_enabled() -> None:
    """Keep manager/share APIs behind the same default-off release flag."""

    raw = os.environ.get("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "")
    enabled = raw.strip().lower() in ("1", "true", "yes", "on")
    if not enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="feature_disabled",
        )


router = APIRouter(
    prefix="/api/skillbuilder",
    tags=["SkillBuilder authorization"],
    dependencies=[Depends(require_skillbuilder_enabled)],
)


class OwnerType(str, Enum):
    person = "person"
    agent = "agent"
    organization = "organization"


class TargetType(str, Enum):
    person = "person"
    agent = "agent"
    organization = "organization"
    public = "public"


class SkillPermission(str, Enum):
    view = "view"
    use = "use"
    edit = "edit"


class ShareTarget(BaseModel):
    type: TargetType
    id: str | None = None

    @model_validator(mode="after")
    def validate_target_id(self) -> ShareTarget:
        if self.type == TargetType.public:
            if self.id is not None:
                raise ValueError("public targets must not include an id")
        elif not isinstance(self.id, str) or not self.id.strip():
            raise ValueError("person, agent, and organization targets require an id")
        elif self.id != self.id.strip():
            raise ValueError("target id must not have surrounding whitespace")
        return self


class ShareGrantInput(BaseModel):
    target: ShareTarget
    permission: SkillPermission
    can_publish: bool = False

    @model_validator(mode="after")
    def validate_capabilities(self) -> ShareGrantInput:
        if self.can_publish and self.permission != SkillPermission.edit:
            raise ValueError("can_publish is only valid for edit permission")
        if self.target.type == TargetType.public and (
            self.permission == SkillPermission.edit or self.can_publish
        ):
            raise ValueError("public shares allow view or use only")
        return self


class ManagerGrantInput(BaseModel):
    user_id: str = Field(min_length=1, max_length=256)


@dataclass(frozen=True)
class SkillAccess:
    """Capabilities derived from ownership, current manager grants, and shares."""

    can_manage: bool = False
    can_read_published: bool = False
    can_read_draft: bool = False
    can_copy: bool = False
    can_use: bool = False
    can_edit: bool = False
    can_publish: bool = False
    is_owner: bool = False


def _claim_ids(user: CurrentUser, *names: str) -> set[str]:
    result: set[str] = set()
    for name in names:
        value = user.claims.get(name)
        if isinstance(value, str) and value.strip():
            result.add(value.strip())
        elif isinstance(value, (tuple, list, set)):
            result.update(str(item).strip() for item in value if str(item).strip())
    return result


def _agent_principal_ids(user: CurrentUser) -> set[str]:
    ids = _claim_ids(user, "agent_id", "agentId", "agent_ids", "agentIds")
    # A service principal may use its verified subject as the agent identity.
    if user.is_service and user.id:
        ids.add(user.id)
    return ids


def resolve_skill_access(
    user: CurrentUser,
    *,
    owner_type: str,
    owner_id: str,
    shares: Iterable[dict[str, Any]],
    is_owner_manager: bool = False,
) -> SkillAccess:
    """Resolve capabilities without consulting untrusted request fields.

    This pure function is also used by the unit tests to exercise the full
    permission matrix. ``shares`` must already be restricted to active rows
    matching the caller by the database adapter.
    """

    if owner_type == OwnerType.person.value and user.id == owner_id:
        return SkillAccess(True, True, True, True, True, True, True, True)
    if owner_type == OwnerType.agent.value and owner_id in _agent_principal_ids(user):
        return SkillAccess(True, True, True, True, True, True, True, True)
    if (
        owner_type in (OwnerType.agent.value, OwnerType.organization.value)
        and is_owner_manager
    ):
        return SkillAccess(True, True, True, True, True, True, True)

    rows = list(shares)
    has_view = any(row["permission"] == SkillPermission.view.value for row in rows)
    has_use = any(row["permission"] == SkillPermission.use.value for row in rows)
    edit_rows = [row for row in rows if row["permission"] == SkillPermission.edit.value]
    if not (has_view or has_use or edit_rows):
        return SkillAccess()

    return SkillAccess(
        can_manage=False,
        can_read_published=True,
        can_read_draft=bool(edit_rows),
        can_copy=has_view or bool(edit_rows),
        can_use=has_use,
        can_edit=bool(edit_rows),
        can_publish=any(bool(row.get("can_publish")) for row in edit_rows),
    )


async def owner_manager_granted(
    conn: Any,
    *,
    owner_type: str,
    owner_id: str,
    manager_user_id: str,
) -> bool:
    """Return whether an active, explicit manager row exists for this owner."""

    if owner_type not in (OwnerType.agent.value, OwnerType.organization.value):
        return False
    try:
        row = await conn.fetchrow(
            """
            SELECT 1
            FROM skill_owner_managers
            WHERE owner_type = $1 AND owner_id = $2
              AND manager_user_id = $3 AND revoked_at IS NULL
            """,
            owner_type,
            owner_id,
            manager_user_id,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="SkillBuilder authorization data is unavailable",
        ) from exc
    return row is not None


async def get_skill_access(conn: Any, user: CurrentUser, skill_id: str) -> SkillAccess:
    """Resolve the current access for one skill; always hits the database."""

    try:
        normalized_id = str(UUID(skill_id))
    except (TypeError, ValueError, AttributeError):
        return SkillAccess()

    try:
        skill = await conn.fetchrow(
            """
            SELECT id, owner_type, owner_id, state
            FROM skillbuilder_skills
            WHERE id = $1::uuid AND state <> 'deleted'
            """,
            normalized_id,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="SkillBuilder authorization data is unavailable",
        ) from exc
    if skill is None:
        return SkillAccess()

    owner_type = str(skill["owner_type"])
    owner_id = str(skill["owner_id"])
    is_manager = False
    if owner_type in (OwnerType.agent.value, OwnerType.organization.value):
        is_manager = await owner_manager_granted(
            conn,
            owner_type=owner_type,
            owner_id=owner_id,
            manager_user_id=user.id,
        )

    if str(skill["state"]) in {"archived", "deleted"}:
        # Archive hides a skill from every recipient immediately. Its owner or
        # explicit manager retains lifecycle access so it can be unarchived.
        return resolve_skill_access(
            user,
            owner_type=owner_type,
            owner_id=owner_id,
            shares=[],
            is_owner_manager=is_manager,
        )

    org_ids = sorted(user.organizations)
    agent_ids = sorted(_agent_principal_ids(user))
    try:
        share_rows = await conn.fetch(
            """
            SELECT permission, can_publish
            FROM skill_shares
            WHERE skill_id = $1::uuid AND revoked_at IS NULL
              AND (
                (target_type = 'person' AND target_id = $2)
                OR (target_type = 'agent' AND target_id = ANY($3::text[]))
                OR (target_type = 'organization' AND target_id = ANY($4::text[]))
                OR (target_type = 'public' AND $5::boolean)
              )
            """,
            normalized_id,
            user.id,
            agent_ids,
            org_ids,
            not user.is_service,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="SkillBuilder authorization data is unavailable",
        ) from exc
    return resolve_skill_access(
        user,
        owner_type=owner_type,
        owner_id=owner_id,
        shares=share_rows,
        is_owner_manager=is_manager,
    )


async def list_shared_skill_ids(conn: Any, user: CurrentUser) -> list[str]:
    """Return explicit active shares for the Shared With Me list.

    Public shares are intentionally excluded: direct-link access remains valid,
    while no public/global skill discovery list is created by this endpoint.
    """

    agent_ids = sorted(_agent_principal_ids(user))
    org_ids = sorted(user.organizations)
    try:
        rows = await conn.fetch(
            """
            SELECT DISTINCT s.id
            FROM skillbuilder_skills AS s
            JOIN skill_shares AS sh ON sh.skill_id = s.id
            WHERE sh.revoked_at IS NULL
              AND s.state NOT IN ('archived', 'deleted')
              AND (s.state = 'published' OR sh.permission = 'edit')
              AND (
                (sh.target_type = 'person' AND sh.target_id = $1)
                OR (sh.target_type = 'agent' AND sh.target_id = ANY($2::text[]))
                OR (sh.target_type = 'organization' AND sh.target_id = ANY($3::text[]))
              )
            ORDER BY s.id
            """,
            user.id,
            agent_ids,
            org_ids,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="SkillBuilder authorization data is unavailable",
        ) from exc
    return [str(row["id"]) for row in rows]


async def require_skill_permission(
    conn: Any,
    user: CurrentUser,
    skill_id: str,
    permission: str,
) -> SkillAccess:
    """Enforce a direct API capability, hiding inaccessible skills as 404."""

    access = await get_skill_access(conn, user, skill_id)
    allowed = {
        "manage": access.can_manage,
        "read_published": access.can_read_published,
        "read_draft": access.can_read_draft,
        "copy": access.can_copy,
        "use": access.can_use,
        "edit": access.can_edit or access.can_manage,
        "publish": access.can_publish,
    }.get(permission, False)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Skill not found"
        )
    return access


async def require_owner_manager(
    conn: Any,
    user: CurrentUser,
    *,
    owner_type: str,
    owner_id: str,
) -> None:
    """Require an explicit, active manager mapping; org membership is irrelevant."""

    if not await owner_manager_granted(
        conn,
        owner_type=owner_type,
        owner_id=owner_id,
        manager_user_id=user.id,
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Owner manager grant required"
        )


async def tombstone_skill_shares(conn: Any, skill_id: str) -> None:
    """Revoke every share in the caller's soft-delete transaction."""

    await conn.execute(
        """
        UPDATE skill_shares
        SET revoked_at = now(), updated_at = now()
        WHERE skill_id = $1::uuid AND revoked_at IS NULL
        """,
        str(UUID(skill_id)),
    )


def _owner_authz_resource(owner_type: str) -> str:
    if owner_type == OwnerType.organization.value:
        return RESOURCE_ORGANIZATION
    if owner_type == OwnerType.agent.value:
        return RESOURCE_AGENT
    raise HTTPException(
        status_code=422, detail="Only agent and organization owners have managers"
    )


async def _authorize_owner_manager_bootstrap(
    conn: Any, user: CurrentUser, *, owner_type: str, owner_id: str
) -> bool:
    """Use explicit platform owner-update authority for initial manager setup.

    The legacy authorize fallback is intentionally disabled here because its
    organization check only proves membership, which is not manager authority.
    """

    if not platform_security_enabled():
        return False
    if owner_type == OwnerType.organization.value:
        tenant = owner_id
    elif owner_type == OwnerType.agent.value:
        try:
            tenant = await conn.fetchval(
                """SELECT t.organization_id::text
                   FROM agents a JOIN teams t ON t.id=a.team_id
                   WHERE a.id::text=$1""",
                owner_id,
            )
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Owner tenant data is unavailable",
            ) from exc
    else:
        return False
    if not tenant:
        return False
    try:
        return await authorize(
            user,
            _owner_authz_resource(owner_type),
            ACTION_UPDATE,
            tenant=tenant,
            resource_key=owner_id,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Owner authorization service is unavailable",
        ) from exc


@router.get("/owners/{owner_type}/{owner_id}/managers")
async def list_owner_managers(
    owner_type: OwnerType,
    owner_id: str,
    user: CurrentUser = Depends(require_user),  # noqa: B008 - FastAPI dependency
) -> dict[str, Any]:
    if owner_type == OwnerType.person:
        raise HTTPException(status_code=404, detail="Owner managers not found")
    async with get_db_connection() as conn:
        await require_owner_manager(
            conn, user, owner_type=owner_type.value, owner_id=owner_id
        )
        rows = await conn.fetch(
            """
            SELECT manager_user_id AS user_id, granted_by, created_at
            FROM skill_owner_managers
            WHERE owner_type = $1 AND owner_id = $2 AND revoked_at IS NULL
            ORDER BY created_at, manager_user_id
            """,
            owner_type.value,
            owner_id,
        )
    return {"items": [dict(row) for row in rows]}


@router.post("/owners/{owner_type}/{owner_id}/managers", status_code=201)
async def grant_owner_manager(
    owner_type: OwnerType,
    owner_id: str,
    request: ManagerGrantInput,
    user: CurrentUser = Depends(require_user),  # noqa: B008 - FastAPI dependency
) -> dict[str, Any]:
    if owner_type == OwnerType.person:
        raise HTTPException(status_code=404, detail="Owner managers not found")
    async with get_db_connection() as conn:
        is_existing_manager = await owner_manager_granted(
            conn,
            owner_type=owner_type.value,
            owner_id=owner_id,
            manager_user_id=user.id,
        )
        if not is_existing_manager and not await _authorize_owner_manager_bootstrap(
            conn, user, owner_type=owner_type.value, owner_id=owner_id
        ):
            raise HTTPException(status_code=403, detail="Owner manager grant required")
        row = await conn.fetchrow(
            """
            INSERT INTO skill_owner_managers
                (owner_type, owner_id, manager_user_id, granted_by, created_at, updated_at, revoked_at)
            VALUES ($1, $2, $3, $4, now(), now(), NULL)
            ON CONFLICT (owner_type, owner_id, manager_user_id) DO UPDATE
                SET granted_by = EXCLUDED.granted_by,
                    updated_at = now(), revoked_at = NULL
            RETURNING manager_user_id AS user_id, granted_by, created_at
            """,
            owner_type.value,
            owner_id,
            request.user_id,
            user.id,
        )
    return dict(row)


@router.delete(
    "/owners/{owner_type}/{owner_id}/managers/{manager_user_id}", status_code=204
)
async def revoke_owner_manager(
    owner_type: OwnerType,
    owner_id: str,
    manager_user_id: str,
    user: CurrentUser = Depends(require_user),  # noqa: B008 - FastAPI dependency
) -> None:
    if owner_type == OwnerType.person:
        raise HTTPException(status_code=404, detail="Owner managers not found")
    async with get_db_connection() as conn:
        await require_owner_manager(
            conn, user, owner_type=owner_type.value, owner_id=owner_id
        )
        result = await conn.execute(
            """
            UPDATE skill_owner_managers
            SET revoked_at = now(), updated_at = now()
            WHERE owner_type = $1 AND owner_id = $2
              AND manager_user_id = $3 AND revoked_at IS NULL
            """,
            owner_type.value,
            owner_id,
            manager_user_id,
        )
    if result == "UPDATE 0":
        raise HTTPException(status_code=404, detail="Owner manager not found")


@router.get("/skills/{skill_id}/shares")
async def list_skill_shares(
    skill_id: str,
    user: CurrentUser = Depends(require_user),  # noqa: B008 - FastAPI dependency
) -> dict[str, Any]:
    async with get_db_connection() as conn:
        await require_skill_permission(conn, user, skill_id, "manage")
        rows = await conn.fetch(
            """
            SELECT id, target_type, target_id, permission, can_publish,
                   granted_by, created_at, updated_at
            FROM skill_shares
            WHERE skill_id = $1::uuid AND revoked_at IS NULL
            ORDER BY created_at, id
            """,
            str(UUID(skill_id)),
        )
    return {"items": [dict(row) for row in rows]}


@router.post("/skills/{skill_id}/shares", status_code=201)
async def grant_skill_share(
    skill_id: str,
    request: ShareGrantInput,
    user: CurrentUser = Depends(require_user),  # noqa: B008 - FastAPI dependency
) -> dict[str, Any]:
    async with get_db_connection() as conn:
        await require_skill_permission(conn, user, skill_id, "manage")
        try:
            row = await conn.fetchrow(
                """
                INSERT INTO skill_shares
                    (skill_id, target_type, target_id, permission, can_publish,
                     granted_by, created_at, updated_at)
                VALUES ($1::uuid, $2, $3, $4, $5, $6, now(), now())
                RETURNING id, target_type, target_id, permission, can_publish,
                          granted_by, created_at, updated_at
                """,
                str(UUID(skill_id)),
                request.target.type.value,
                request.target.id,
                request.permission.value,
                request.can_publish,
                user.id,
            )
        except Exception as exc:
            # A duplicate active target is a conflict; DB/network errors remain
            # errors and are handled by the application-level 503 boundary.
            if exc.__class__.__name__ == "UniqueViolationError":
                raise HTTPException(
                    status_code=409,
                    detail="An active share already exists for this target",
                ) from exc
            raise
    return dict(row)


@router.patch("/skills/{skill_id}/shares/{share_id}")
async def update_skill_share(
    skill_id: str,
    share_id: UUID,
    request: ShareGrantInput,
    user: CurrentUser = Depends(require_user),  # noqa: B008 - FastAPI dependency
) -> dict[str, Any]:
    async with get_db_connection() as conn:
        await require_skill_permission(conn, user, skill_id, "manage")
        row = await conn.fetchrow(
            """
            UPDATE skill_shares
            SET target_type = $3, target_id = $4, permission = $5,
                can_publish = $6, updated_at = now()
            WHERE id = $1::uuid AND skill_id = $2::uuid AND revoked_at IS NULL
            RETURNING id, target_type, target_id, permission, can_publish,
                      granted_by, created_at, updated_at
            """,
            str(share_id),
            str(UUID(skill_id)),
            request.target.type.value,
            request.target.id,
            request.permission.value,
            request.can_publish,
        )
    if row is None:
        raise HTTPException(status_code=404, detail="Share not found")
    return dict(row)


@router.delete("/skills/{skill_id}/shares/{share_id}", status_code=204)
async def revoke_skill_share(
    skill_id: str,
    share_id: UUID,
    user: CurrentUser = Depends(require_user),  # noqa: B008 - FastAPI dependency
) -> None:
    async with get_db_connection() as conn:
        await require_skill_permission(conn, user, skill_id, "manage")
        result = await conn.execute(
            """
            UPDATE skill_shares
            SET revoked_at = now(), updated_at = now()
            WHERE id = $1::uuid AND skill_id = $2::uuid AND revoked_at IS NULL
            """,
            str(share_id),
            str(UUID(skill_id)),
        )
    if result == "UPDATE 0":
        raise HTTPException(status_code=404, detail="Share not found")
