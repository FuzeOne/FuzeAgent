"""SkillBuilder draft, publication, history, and lifecycle HTTP API."""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

try:
    from . import fuze_security
    from .app_builds.flags import is_enabled
    from .auth import CurrentUser, get_current_user, platform_security_enabled
    from .database import get_db_connection
    from .skillbuilder_document import (
        InvalidSkillDocument,
        derive_fields,
        parse_document,
    )
    from .skillbuilder_permissions import (
        SkillAccess,
        list_shared_skill_ids,
        require_owner_manager,
        require_skill_permission,
        resolve_skill_access,
    )
    from .skillbuilder_store import (
        InvalidLifecycle,
        RevisionConflict,
        SkillBuilderStore,
    )
except ImportError:  # pragma: no cover - flat imports for older test harnesses
    import fuze_security
    from app_builds.flags import is_enabled
    from auth import CurrentUser, get_current_user, platform_security_enabled
    from database import get_db_connection
    from skillbuilder_document import (
        InvalidSkillDocument,
        derive_fields,
        parse_document,
    )
    from skillbuilder_permissions import (
        SkillAccess,
        list_shared_skill_ids,
        require_owner_manager,
        require_skill_permission,
        resolve_skill_access,
    )
    from skillbuilder_store import InvalidLifecycle, RevisionConflict, SkillBuilderStore

router = APIRouter(prefix="/api/skillbuilder", tags=["skillbuilder"])
FLAG_KEY = "fuzeagent.skill-builder.enabled"


async def get_skillbuilder_current_user(
    request: Request, user: CurrentUser = Depends(get_current_user)
) -> CurrentUser:
    """Resolve a verified tenant only for SkillBuilder requests.

    The optional header is an untrusted selector. FuzeFront Security must prove
    membership by returning an identity from ``/session?tenant=...`` before its
    ``tenantId`` is used. If no selector is supplied, a sole active workspace is
    resolved through the same proof endpoint; zero or multiple workspaces remain
    tenantless and are rejected by the route's normal tenant guard.
    """
    if (
        user is None
        or user.tenant_id
        or not user.token
        or not platform_security_enabled()
    ):
        return user

    selected_tenant = (request.headers.get("X-Fuze-Tenant") or "").strip()
    try:
        if selected_tenant:
            expected_tenant = selected_tenant
            identity = await fuze_security.get_session(
                user.token,
                tenant=expected_tenant,
                raise_on_service_error=True,
            )
        else:
            workspace_ids = await fuze_security.get_session_workspaces(
                user.token, raise_on_service_error=True
            )
            if workspace_ids is None or len(workspace_ids) != 1:
                return user
            expected_tenant = workspace_ids[0]
            identity = await fuze_security.get_session(
                user.token,
                tenant=expected_tenant,
                raise_on_service_error=True,
            )
    except fuze_security.SecurityServiceUnavailable as exc:
        raise HTTPException(
            status_code=503, detail="Tenant verification is unavailable"
        ) from exc

    if (
        identity is None
        or identity.userId != user.id
        or identity.tenantId != expected_tenant
    ):
        return user
    return CurrentUser.from_identity(identity, token=user.token)


SKILL_USER_DEPENDENCY = Depends(get_skillbuilder_current_user)
USER_DEPENDENCY = Depends(get_current_user)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OwnerSelection(StrictModel):
    type: Literal["person", "agent", "organization"] = "person"
    # For agent/org this is a target selector only and must pass manager authz.
    id: str | None = None


class CreateSkill(StrictModel):
    document: str = Field(min_length=1, max_length=1_000_000)
    owner: OwnerSelection = Field(default_factory=OwnerSelection)


class DraftWrite(StrictModel):
    document: str = Field(min_length=1, max_length=1_000_000)
    expected_revision: int = Field(ge=1)


class RevisionWrite(StrictModel):
    expected_revision: int = Field(ge=1)
    note: str | None = Field(default=None, max_length=2000)


class RestoreWrite(StrictModel):
    version: int = Field(ge=1)
    note: str = Field(min_length=1, max_length=2000)
    mode: Literal["draft", "publish"]
    expected_revision: int = Field(ge=1)


class CopySkill(StrictModel):
    version: int | None = Field(default=None, ge=1)


def _enabled() -> bool:
    return is_enabled(
        FLAG_KEY,
        False,
        {
            "app": "fuzeagent-orchestrator",
            "environment": __import__("os").environ.get("ENVIRONMENT", "local"),
        },
    )


@router.get("/status")
async def skillbuilder_status(user: CurrentUser = USER_DEPENDENCY) -> dict[str, Any]:
    """Authenticated runtime flag read; intentionally available while the feature is OFF."""
    return {"enabled": _enabled(), "flag": FLAG_KEY}


def _tenant(user: CurrentUser) -> str:
    if not user.tenant_id:
        raise HTTPException(
            status_code=403, detail="A current organization tenant is required"
        )
    return user.tenant_id


def _etag(revision: int) -> str:
    return f'"{revision}"'


def _response(
    skill: dict[str, Any], response: Response, access: SkillAccess, **extra: Any
) -> dict[str, Any]:
    response.headers["ETag"] = _etag(skill["revision"])
    fields = derive_fields(skill["document"])
    if access.is_owner:
        permission = "owner"
    elif access.can_manage:
        permission = "manager"
    elif access.can_edit:
        permission = "edit"
    elif access.can_copy:
        permission = "view"
    elif access.can_use:
        permission = "use"
    else:
        permission = None
    return {
        **skill,
        "fields": fields,
        "permission": permission,
        "is_owner": access.is_owner,
        "can_manage": access.can_manage,
        "can_read_draft": access.can_read_draft,
        "can_read_published": access.can_read_published,
        "can_publish": access.can_publish,
        "can_copy": access.can_copy,
        "can_use": access.can_use,
        "can_edit": access.can_edit,
        **extra,
    }


def _check_document(document: str) -> None:
    try:
        parse_document(document)
    except InvalidSkillDocument as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _conflict(exc: RevisionConflict) -> HTTPException:
    return HTTPException(
        status_code=409,
        detail={"error": "revision_conflict", "current_revision": exc.current_revision},
        headers={"ETag": _etag(exc.current_revision)},
    )


async def _require_permission(
    skill_id: UUID, user: CurrentUser, permission: str
) -> SkillAccess:
    try:
        async with get_db_connection() as conn:
            return await require_skill_permission(conn, user, str(skill_id), permission)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=503, detail="SkillBuilder authorization data is unavailable"
        ) from exc


async def _load_readable_skill(
    skill_id: UUID, user: CurrentUser
) -> tuple[dict[str, Any], SkillAccess]:
    try:
        access = await _require_permission(skill_id, user, "read_draft")
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        access = await _require_permission(skill_id, user, "read_published")
    skill = await SkillBuilderStore.get_by_id(skill_id)
    if skill is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    if not access.can_read_draft:
        versions = await SkillBuilderStore.versions(skill_id)
        if not versions:
            raise HTTPException(status_code=404, detail="Published skill not found")
        version = versions[-1]
        skill["document"] = version["document"]
        skill["state"] = "published"
        skill["revision"] = version["version"]
        skill["published_version"] = version["version"]
        skill["created_by"] = version["published_by"]
        skill["updated_by"] = version["published_by"]
    return skill, access


@router.get("/catalog/custom-fields")
async def custom_fields_catalog(user: CurrentUser = USER_DEPENDENCY) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    return {
        "items": [
            {"id": "audience", "name": "Audience", "type": "text", "required": False},
            {
                "id": "estimated_minutes",
                "name": "Estimated minutes",
                "type": "number",
                "required": False,
            },
            {
                "id": "requires_approval",
                "name": "Requires approval",
                "type": "boolean",
                "required": False,
            },
            {
                "id": "review_date",
                "name": "Review date",
                "type": "date",
                "required": False,
            },
            {
                "id": "platform",
                "name": "Platform",
                "type": "single_choice",
                "required": False,
                "options": [
                    {"id": "web", "label": "Web"},
                    {"id": "mobile", "label": "Mobile"},
                ],
            },
            {
                "id": "capabilities",
                "name": "Capabilities",
                "type": "multi_choice",
                "required": False,
                "options": [
                    {"id": "read", "label": "Read"},
                    {"id": "write", "label": "Write"},
                    {"id": "execute", "label": "Execute"},
                ],
            },
            {
                "id": "reference_url",
                "name": "Reference URL",
                "type": "link",
                "required": False,
            },
        ]
    }


@router.post("/skills", status_code=201)
async def create_skill(
    payload: CreateSkill, response: Response, user: CurrentUser = SKILL_USER_DEPENDENCY
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    _check_document(payload.document)
    owner_type = payload.owner.type
    owner_is_manager = False
    if owner_type == "person":
        tenant_id = _tenant(user)
        if payload.owner.id not in (None, user.id):
            raise HTTPException(
                status_code=403,
                detail="Person owner is derived from authenticated identity",
            )
        owner_id = user.id
    else:
        if not payload.owner.id:
            raise HTTPException(
                status_code=422, detail="Agent or organization owner ID is required"
            )
        owner_id = payload.owner.id
        try:
            async with get_db_connection() as conn:
                if owner_type == "organization":
                    tenant_id = await conn.fetchval(
                        "SELECT id::text FROM organizations WHERE id::text=$1",
                        owner_id,
                    )
                else:
                    tenant_id = await conn.fetchval(
                        """SELECT t.organization_id::text
                           FROM agents a JOIN teams t ON t.id=a.team_id
                           WHERE a.id::text=$1""",
                        owner_id,
                    )
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503,
                detail="SkillBuilder owner data is unavailable",
            ) from exc
        if tenant_id is None:
            raise HTTPException(status_code=404, detail="Owner entity not found")
        owner_access = resolve_skill_access(
            user, owner_type=owner_type, owner_id=owner_id, shares=[]
        )
        if not owner_access.is_owner:
            try:
                async with get_db_connection() as conn:
                    await require_owner_manager(
                        conn, user, owner_type=owner_type, owner_id=owner_id
                    )
                owner_is_manager = True
            except HTTPException:
                raise
            except Exception as exc:
                raise HTTPException(
                    status_code=503,
                    detail="SkillBuilder authorization data is unavailable",
                ) from exc
    skill = await SkillBuilderStore.create(
        tenant_id=tenant_id,
        owner_type=owner_type,
        owner_id=owner_id,
        user_id=user.id,
        document=payload.document,
    )
    access = resolve_skill_access(
        user,
        owner_type=owner_type,
        owner_id=owner_id,
        shares=[],
        is_owner_manager=owner_is_manager,
    )
    return _response(skill, response, access=access, latest_version=None)


@router.post("/skills/{skill_id}/copy", status_code=201)
async def copy_skill(
    skill_id: UUID,
    response: Response,
    payload: CopySkill | None = None,
    user: CurrentUser = SKILL_USER_DEPENDENCY,
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    await _require_permission(skill_id, user, "copy")
    versions = await SkillBuilderStore.versions(skill_id)
    if not versions:
        raise HTTPException(
            status_code=409, detail="Skill has no published version to copy"
        )
    requested = (
        payload.version
        if payload and payload.version is not None
        else versions[-1]["version"]
    )
    snapshot = await SkillBuilderStore.get_version(skill_id, requested)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="Published version not found")
    copied = await SkillBuilderStore.create(
        tenant_id=_tenant(user),
        owner_type="person",
        owner_id=user.id,
        user_id=user.id,
        document=snapshot["document"],
        source_skill_id=skill_id,
        source_version=requested,
    )
    return _response(
        copied,
        response,
        access=resolve_skill_access(
            user, owner_type="person", owner_id=user.id, shares=[]
        ),
        latest_version=None,
        source={"skill_id": str(skill_id), "version": requested},
    )


@router.get("/skills")
async def list_skills(
    response: Response,
    scope: Literal["owned", "shared"] = "owned",
    cursor: str | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    user: CurrentUser = SKILL_USER_DEPENDENCY,
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    if scope == "shared":
        try:
            async with get_db_connection() as conn:
                ids = await list_shared_skill_ids(conn, user)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503,
                detail="SkillBuilder authorization data is unavailable",
            ) from exc
        if cursor:
            try:
                cursor = str(UUID(cursor))
            except ValueError as exc:
                raise HTTPException(status_code=400, detail="Invalid cursor") from exc
            ids = [item for item in ids if item > cursor]
        candidates = ids[: limit + 1]
        has_more = len(candidates) > limit
        items = []
        for item_id in candidates[:limit]:
            try:
                skill, access = await _load_readable_skill(UUID(item_id), user)
            except HTTPException as exc:
                if exc.status_code == 404:
                    continue
                raise
            summary = _response(skill, Response(), access=access)
            summary.pop("document", None)
            items.append(summary)
        next_cursor = candidates[limit - 1] if has_more and candidates else None
        response.headers["X-Next-Cursor"] = next_cursor or ""
        return {"items": items, "next_cursor": next_cursor}

    owner_keys = {("person", user.id)}
    manager_owner_keys: set[tuple[str, str]] = set()
    claims = user.claims
    agent_ids = (
        claims.get("agent_id")
        or claims.get("agentId")
        or claims.get("agent_ids")
        or claims.get("agentIds")
        or []
    )
    if isinstance(agent_ids, str):
        agent_ids = [agent_ids]
    owner_keys.update(("agent", str(item)) for item in agent_ids if str(item))
    if user.is_service and user.id:
        owner_keys.add(("agent", user.id))
    try:
        async with get_db_connection() as conn:
            manager_rows = await conn.fetch(
                """SELECT owner_type,owner_id FROM skill_owner_managers
                   WHERE manager_user_id=$1 AND revoked_at IS NULL""",
                user.id,
            )
        manager_owner_keys = {
            (row["owner_type"], row["owner_id"]) for row in manager_rows
        }
        owner_keys.update(manager_owner_keys)
    except Exception as exc:
        raise HTTPException(
            status_code=503, detail="SkillBuilder authorization data is unavailable"
        ) from exc
    all_items = []
    for owner_type, owner_id in owner_keys:
        owned, _ = await SkillBuilderStore.list_owned(
            tenant_id=_tenant(user) if owner_type == "person" else None,
            owner_type=owner_type,
            owner_id=owner_id,
            limit=limit + 1,
            cursor=cursor,
        )
        for item in owned:
            access = resolve_skill_access(
                user,
                owner_type=owner_type,
                owner_id=owner_id,
                shares=[],
                is_owner_manager=(owner_type, owner_id) in manager_owner_keys,
            )
            item.update(
                {
                    "fields": derive_fields(item["document"]),
                    "permission": "owner" if access.is_owner else "manager",
                    "is_owner": access.is_owner,
                    "can_manage": access.can_manage,
                    "can_read_draft": access.can_read_draft,
                    "can_read_published": access.can_read_published,
                    "can_publish": access.can_publish,
                    "can_copy": access.can_copy,
                    "can_use": access.can_use,
                    "can_edit": access.can_edit,
                }
            )
            item.pop("document", None)
            all_items.append(item)
    all_items.sort(key=lambda item: item["id"], reverse=True)
    has_more = len(all_items) > limit
    items = all_items[:limit]
    next_cursor = items[-1]["id"] if has_more and items else None
    response.headers["X-Next-Cursor"] = next_cursor or ""
    return {"items": items, "next_cursor": next_cursor}


@router.get("/skills/{skill_id}")
async def get_skill(
    skill_id: UUID, response: Response, user: CurrentUser = SKILL_USER_DEPENDENCY
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    skill, access = await _load_readable_skill(skill_id, user)
    versions = await SkillBuilderStore.versions(skill_id)
    return _response(
        skill,
        response,
        access=access,
        latest_version=versions[-1]["version"] if versions else None,
    )


@router.get("/skills/{skill_id}/versions")
async def list_versions(
    skill_id: UUID, user: CurrentUser = SKILL_USER_DEPENDENCY
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    await _load_readable_skill(skill_id, user)
    return {"items": await SkillBuilderStore.versions(skill_id)}


@router.get("/skills/{skill_id}/events")
async def list_skill_events(
    skill_id: UUID, user: CurrentUser = SKILL_USER_DEPENDENCY
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    await _require_permission(skill_id, user, "read_draft")
    return {"items": await SkillBuilderStore.events(skill_id)}


@router.get("/skills/{skill_id}/versions/{version}")
async def get_version(
    skill_id: UUID, version: int, user: CurrentUser = SKILL_USER_DEPENDENCY
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    await _load_readable_skill(skill_id, user)
    result = await SkillBuilderStore.get_version(skill_id, version)
    if result is None:
        raise HTTPException(status_code=404, detail="Published version not found")
    return {**result, "fields": derive_fields(result["document"])}


@router.put("/skills/{skill_id}/draft")
async def save_draft(
    skill_id: UUID,
    payload: DraftWrite,
    response: Response,
    user: CurrentUser = SKILL_USER_DEPENDENCY,
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    await _require_permission(skill_id, user, "edit")
    stored = await SkillBuilderStore.get_by_id(skill_id)
    if stored is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    _check_document(payload.document)
    try:
        skill = await SkillBuilderStore.save_draft(
            skill_id,
            stored["tenant_id"],
            user.id,
            payload.document,
            payload.expected_revision,
        )
    except RevisionConflict as exc:
        raise _conflict(exc) from exc
    except InvalidLifecycle as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    access = await _require_permission(skill_id, user, "read_draft")
    return _response(skill, response, access=access)


@router.post("/skills/{skill_id}/publish")
async def publish(
    skill_id: UUID,
    payload: RevisionWrite,
    response: Response,
    user: CurrentUser = SKILL_USER_DEPENDENCY,
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    await _require_permission(skill_id, user, "publish")
    stored = await SkillBuilderStore.get_by_id(skill_id)
    if stored is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    try:
        skill, version = await SkillBuilderStore.publish(
            skill_id,
            stored["tenant_id"],
            user.id,
            payload.expected_revision,
            payload.note,
        )
    except RevisionConflict as exc:
        raise _conflict(exc) from exc
    except InvalidLifecycle as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    access = await _require_permission(skill_id, user, "read_draft")
    return _response(skill, response, access=access, latest_version=version)


@router.post("/skills/{skill_id}/restore")
async def restore(
    skill_id: UUID,
    payload: RestoreWrite,
    response: Response,
    user: CurrentUser = SKILL_USER_DEPENDENCY,
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    permission = "publish" if payload.mode == "publish" else "edit"
    await _require_permission(skill_id, user, permission)
    stored = await SkillBuilderStore.get_by_id(skill_id)
    if stored is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    try:
        skill, version = await SkillBuilderStore.restore(
            skill_id,
            stored["tenant_id"],
            user.id,
            payload.version,
            payload.note,
            payload.mode,
            payload.expected_revision,
        )
    except RevisionConflict as exc:
        raise _conflict(exc) from exc
    except InvalidLifecycle as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return _response(
        skill,
        response,
        access=await _require_permission(skill_id, user, "read_draft"),
        latest_version=version,
        restored_from=payload.version,
    )


async def _transition(
    skill_id: UUID,
    payload: RevisionWrite,
    action: str,
    response: Response,
    user: CurrentUser,
) -> dict[str, Any]:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    access = await _require_permission(skill_id, user, "manage")
    stored = await SkillBuilderStore.get_by_id(skill_id)
    if stored is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    try:
        skill = await SkillBuilderStore.transition(
            skill_id, stored["tenant_id"], user.id, payload.expected_revision, action
        )
    except RevisionConflict as exc:
        raise _conflict(exc) from exc
    except InvalidLifecycle as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return _response(skill, response, access=access)


@router.post("/skills/{skill_id}/archive")
async def archive(
    skill_id: UUID,
    payload: RevisionWrite,
    response: Response,
    user: CurrentUser = SKILL_USER_DEPENDENCY,
) -> dict[str, Any]:
    return await _transition(skill_id, payload, "archive", response, user)


@router.post("/skills/{skill_id}/unarchive")
async def unarchive(
    skill_id: UUID,
    payload: RevisionWrite,
    response: Response,
    user: CurrentUser = SKILL_USER_DEPENDENCY,
) -> dict[str, Any]:
    return await _transition(skill_id, payload, "unarchive", response, user)


@router.post("/skills/{skill_id}/delete", status_code=204)
async def soft_delete(
    skill_id: UUID, payload: RevisionWrite, user: CurrentUser = SKILL_USER_DEPENDENCY
) -> Response:
    if not _enabled():
        return JSONResponse(status_code=503, content={"error": "feature_disabled"})
    result = await _transition(skill_id, payload, "delete", Response(), user)
    if isinstance(result, Response):
        return result
    return Response(status_code=204)
