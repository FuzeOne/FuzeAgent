"""Signed-in, version-pinned Marketplace for public SkillBuilder skills.

The adapter contract is intentionally small so additional asset types can be
registered later. This release registers only the SkillBuilder skill adapter.
Public marketplace audience never means anonymous access: every route requires
the authenticated FuzeFront identity, and source capabilities are re-evaluated
for each reader and install.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from typing import Any, Protocol
from uuid import UUID, uuid4

from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from pydantic import BaseModel, ConfigDict, Field, field_validator

try:
    from .auth import CurrentUser, require_user
    from .database import get_db_connection
    from .marketplace_store import MarketplaceStore
    from .skillbuilder_document import (
        InvalidSkillDocument,
        derive_fields,
        parse_document,
    )
    from .skillbuilder_permissions import (
        SkillAccess,
        get_skill_access,
        require_skill_permission,
    )
    from .skillbuilder_router import get_skillbuilder_current_user
    from .skillbuilder_store import SkillBuilderStore
except ImportError:  # pragma: no cover - flat orchestrator imports
    from auth import CurrentUser, require_user
    from database import get_db_connection
    from marketplace_store import MarketplaceStore
    from skillbuilder_document import (
        InvalidSkillDocument,
        derive_fields,
        parse_document,
    )
    from skillbuilder_permissions import (
        SkillAccess,
        get_skill_access,
        require_skill_permission,
    )
    from skillbuilder_router import get_skillbuilder_current_user
    from skillbuilder_store import SkillBuilderStore

router = APIRouter(prefix="/api/marketplace", tags=["Marketplace"])
REQUIRED_USER_DEPENDENCY = Depends(require_user)
IDEMPOTENCY_HEADER = Header(alias="Idempotency-Key")


async def _marketplace_user(
    request: Request, user: CurrentUser = REQUIRED_USER_DEPENDENCY
) -> CurrentUser:
    return await get_skillbuilder_current_user(request, user)


USER_DEPENDENCY = Depends(_marketplace_user)

_SECRET_MARKERS = (
    re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----", re.IGNORECASE),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{24,}\b"),
)


def _enabled() -> bool:
    value = os.environ.get("FEATURE_FLAG_FUZEAGENT_MARKETPLACE_ENABLED", "")
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _skillbuilder_enabled() -> bool:
    value = os.environ.get("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "")
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _require_enabled() -> None:
    if not _enabled() or not _skillbuilder_enabled():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="feature_disabled",
        )


@router.get("/status")
async def marketplace_status(user: CurrentUser = USER_DEPENDENCY) -> dict[str, Any]:
    """Authenticated availability signal; readable while the feature is off."""
    del user
    return {
        "enabled": _enabled() and _skillbuilder_enabled(),
        "flag": "fuzeagent.marketplace.enabled",
    }


def _tenant(user: CurrentUser) -> str:
    if not user.tenant_id:
        raise HTTPException(
            status_code=403, detail="A current organization tenant is required"
        )
    return user.tenant_id


def _digest(document: str) -> str:
    return hashlib.sha256(document.encode("utf-8")).hexdigest()


def _contains_secret_marker(document: str) -> bool:
    return any(pattern.search(document) for pattern in _SECRET_MARKERS)


def _display_name(user: CurrentUser) -> str:
    for key in ("displayName", "display_name", "name"):
        value = user.claims.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()[:160]
    return user.id


def _capabilities(access: SkillAccess, *, public: bool) -> dict[str, bool]:
    if access.is_owner or access.can_manage:
        return {
            "view": True,
            "read_published": True,
            "copy": True,
            "use": True,
            "edit": True,
            "publish": True,
            "public": bool(public),
        }
    return {
        "view": bool(access.can_read_draft or access.can_edit),
        "read_published": bool(access.can_read_published),
        "copy": bool(access.can_copy),
        "use": bool(access.can_use),
        "edit": bool(access.can_edit or access.can_manage),
        "publish": bool(access.can_publish),
        "public": bool(public),
    }


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MarketplaceSource(StrictModel):
    type: str
    id: str
    version: int = Field(gt=0)

    @field_validator("type")
    @classmethod
    def only_skill_source_in_v1(cls, value: str) -> str:
        if value != "skill":
            raise ValueError(
                "Marketplace v1 currently supports SkillBuilder skills only"
            )
        return value

    @field_validator("id")
    @classmethod
    def valid_uuid(cls, value: str) -> str:
        try:
            return str(UUID(value))
        except (ValueError, TypeError) as exc:
            raise ValueError("Skill source id must be a UUID") from exc


class ListingMetadata(StrictModel):
    title: str | None = Field(default=None, min_length=1, max_length=160)
    summary: str | None = Field(default=None, max_length=2000)
    tags: list[str] | None = Field(default=None, max_length=20)

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, values: list[str] | None) -> list[str] | None:
        if values is None:
            return None
        clean = [value.strip() for value in values]
        if any(not value or len(value) > 64 for value in clean):
            raise ValueError("Marketplace tags must contain 1-64 characters")
        if len(set(clean)) != len(clean):
            raise ValueError("Marketplace tags must be unique")
        return clean


class PublishListing(StrictModel):
    source: MarketplaceSource
    visibility: str = "public"
    metadata: ListingMetadata | None = None

    @field_validator("visibility")
    @classmethod
    def only_signed_in_public_audience(cls, value: str) -> str:
        if value != "public":
            raise ValueError(
                "Marketplace v1 visibility must be public to signed-in users"
            )
        return value


class InstallRequest(StrictModel):
    """The user confirms the install; options are deliberately not accepted."""


class MarketplaceSourceAdapter(Protocol):
    asset_type: str

    async def publish_snapshot(
        self, *, user: CurrentUser, tenant_id: str, source_id: str, version: int
    ) -> dict[str, Any]: ...

    async def effective_capabilities(
        self, *, user: CurrentUser, source_id: str
    ) -> dict[str, bool]: ...

    async def install(
        self,
        *,
        listing: dict[str, Any],
        user: CurrentUser,
        tenant_id: str,
        idempotency_key: UUID,
    ) -> dict[str, Any]: ...


class SkillMarketplaceAdapter:
    asset_type = "skill"

    @staticmethod
    async def _public_share(skill_id: str, conn: Any) -> bool:
        value = await conn.fetchval(
            """SELECT EXISTS (
                   SELECT 1 FROM skill_shares sh
                   JOIN skillbuilder_skills s ON s.id=sh.skill_id
                   WHERE sh.skill_id=$1::uuid AND sh.target_type='public'
                     AND sh.revoked_at IS NULL AND s.state NOT IN ('archived','deleted')
               )""",
            skill_id,
        )
        return bool(value)

    async def publish_snapshot(
        self, *, user: CurrentUser, tenant_id: str, source_id: str, version: int
    ) -> dict[str, Any]:
        try:
            async with get_db_connection() as conn:
                access = await require_skill_permission(
                    conn, user, source_id, "publish"
                )
                skill = await conn.fetchrow(
                    """SELECT state, tenant_id FROM skillbuilder_skills
                       WHERE id=$1::uuid""",
                    source_id,
                )
                if skill is None:
                    raise HTTPException(status_code=404, detail="Skill not found")
                if skill["state"] in {"deleted", "archived"}:
                    raise HTTPException(
                        status_code=409,
                        detail="Archived or deleted skills cannot be published",
                    )
                public = await self._public_share(source_id, conn)
                if not public:
                    raise HTTPException(
                        status_code=403,
                        detail="An active public SkillBuilder share is required",
                    )
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="Skill source authorization is unavailable"
            ) from exc

        exact = await SkillBuilderStore.get_version(UUID(source_id), version)
        if exact is None:
            raise HTTPException(
                status_code=404, detail="Published skill version not found"
            )
        document = exact.get("document")
        if not isinstance(document, str):
            raise HTTPException(
                status_code=422, detail="Published skill snapshot is invalid"
            )
        try:
            metadata, _body = parse_document(document)
            fields = derive_fields(document)
        except InvalidSkillDocument as exc:
            raise HTTPException(
                status_code=422, detail="Published skill snapshot is invalid"
            ) from exc
        if _contains_secret_marker(document):
            raise HTTPException(
                status_code=422,
                detail="Marketplace publication is blocked by a secret-like value; remove it from the skill first",
            )
        raw_fields = fields.get("custom_fields", []) if isinstance(fields, dict) else []
        if isinstance(raw_fields, dict):
            field_items = [
                {"id": field_id, **value}
                for field_id, value in raw_fields.items()
                if isinstance(value, dict)
            ]
        elif isinstance(raw_fields, list):
            field_items = raw_fields
        else:
            field_items = []
        required = []
        for field in field_items:
            if isinstance(field, dict):
                required.append(
                    {
                        key: field[key]
                        for key in ("id", "name", "type", "required", "options")
                        if key in field
                    }
                )
        source_caps = _capabilities(access, public=public)
        return {
            "type": "skill",
            "id": source_id,
            "version": version,
            "digest": _digest(document),
            "snapshot": {"document": document},
            "source_capabilities": source_caps,
            "required_configuration": required,
            "title": str(metadata.get("name") or "Skill")[:160],
            "summary": str(metadata.get("description") or "")[:2000],
            "tags": [str(tag)[:64] for tag in metadata.get("tags", [])[:20]],
            "compatibility": {},
        }

    async def effective_capabilities(
        self, *, user: CurrentUser, source_id: str
    ) -> dict[str, bool]:
        try:
            async with get_db_connection() as conn:
                access = await get_skill_access(conn, user, source_id)
                public = await self._public_share(source_id, conn)
                if access.is_owner or access.can_manage:
                    return _capabilities(access, public=public)
                agent_ids = set()
                for name in ("agent_id", "agentId", "agent_ids", "agentIds"):
                    value = user.claims.get(name)
                    if isinstance(value, str) and value.strip():
                        agent_ids.add(value.strip())
                    elif isinstance(value, (tuple, list, set)):
                        agent_ids.update(
                            str(item).strip() for item in value if str(item).strip()
                        )
                if user.is_service and user.id:
                    agent_ids.add(user.id)
                rows = await conn.fetch(
                    """SELECT target_type, permission, can_publish
                       FROM skill_shares WHERE skill_id=$1::uuid AND revoked_at IS NULL
                         AND ((target_type='person' AND target_id=$2)
                           OR (target_type='agent' AND target_id=ANY($3::text[]))
                           OR (target_type='organization' AND target_id=ANY($4::text[]))
                           OR (target_type='public' AND $5::boolean))""",
                    source_id,
                    user.id,
                    sorted(agent_ids),
                    sorted(user.organizations),
                    not user.is_service,
                )
            permissions = {row["permission"] for row in rows}
            return {
                "view": "view" in permissions or "edit" in permissions,
                "read_published": bool(access.can_read_published),
                "copy": "view" in permissions or "edit" in permissions,
                "use": "use" in permissions,
                "edit": "edit" in permissions,
                "publish": any(bool(row["can_publish"]) for row in rows),
                "public": public,
            }
        except HTTPException as exc:
            if exc.status_code == 404:
                return {
                    "view": False,
                    "read_published": False,
                    "copy": False,
                    "use": False,
                    "edit": False,
                    "publish": False,
                    "public": False,
                }
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="Skill source authorization is unavailable"
            ) from exc

    async def install(
        self,
        *,
        listing: dict[str, Any],
        user: CurrentUser,
        tenant_id: str,
        idempotency_key: UUID,
    ) -> dict[str, Any]:
        """Reauthorize and create copy plus audit record atomically."""
        listing_id = UUID(listing["id"])
        source = listing["source"]
        source_id = str(UUID(source["id"]))
        version = int(source["version"])
        installed_id = uuid4()
        install_id = uuid4()
        from datetime import UTC, datetime

        now = datetime.now(UTC)
        try:
            async with get_db_connection() as conn, conn.transaction():
                live_listing = await conn.fetchrow(
                    """SELECT id FROM asset_marketplace_listings
                       WHERE id=$1 AND status='published' AND visibility='public'
                       FOR UPDATE""",
                    listing_id,
                )
                if live_listing is None:
                    raise HTTPException(
                        status_code=404, detail="Marketplace listing not found"
                    )
                existing_install = await conn.fetchrow(
                    """SELECT id, installed_asset_id, installed_at
                       FROM asset_marketplace_installs
                       WHERE tenant_id=$1 AND installed_by=$2 AND listing_id=$3
                         AND idempotency_key=$4 AND status='installed'""",
                    tenant_id,
                    user.id,
                    listing_id,
                    idempotency_key,
                )
                if existing_install is not None:
                    return {
                        "install_id": str(existing_install["id"]),
                        "listing_id": str(listing_id),
                        "type": "skill",
                        "source": source,
                        "installed_asset": {
                            "id": existing_install["installed_asset_id"],
                            "type": "skill",
                        },
                        "installed_at": existing_install["installed_at"].isoformat(),
                        "idempotent_replay": True,
                    }
                public_share = await conn.fetchrow(
                    """SELECT id FROM skill_shares
                       WHERE skill_id=$1::uuid AND target_type='public'
                         AND revoked_at IS NULL FOR SHARE""",
                    source_id,
                )
                if public_share is None:
                    raise HTTPException(
                        status_code=404, detail="Marketplace listing not found"
                    )
                access = await require_skill_permission(conn, user, source_id, "copy")
                if not access.can_copy:
                    raise HTTPException(
                        status_code=404, detail="Marketplace listing not found"
                    )
                source_row = await conn.fetchrow(
                    """SELECT v.document, s.state FROM skillbuilder_skill_versions v
                       JOIN skillbuilder_skills s ON s.id=v.skill_id
                       WHERE v.skill_id=$1::uuid AND v.version=$2
                       FOR SHARE OF s""",
                    source_id,
                    version,
                )
                if source_row is None:
                    raise HTTPException(
                        status_code=404, detail="Published skill version not found"
                    )
                if source_row["state"] in {"archived", "deleted"}:
                    raise HTTPException(
                        status_code=404, detail="Marketplace listing not found"
                    )
                document = source_row["document"]
                snapshot_document = listing.get("snapshot", {}).get("document")
                if (
                    not isinstance(snapshot_document, str)
                    or _digest(document) != source["digest"]
                    or _digest(snapshot_document) != source["digest"]
                ):
                    raise HTTPException(
                        status_code=409, detail="Published skill digest mismatch"
                    )
                row = await conn.fetchrow(
                    """INSERT INTO skillbuilder_skills
                       (id, tenant_id, owner_type, owner_id, state, draft_document,
                        draft_revision, created_by, updated_by, source_skill_id,
                        source_version, created_at, updated_at)
                       VALUES ($1,$2,'person',$3,'draft',$4,1,$5,$5,$6,$7,$8,$8)
                       RETURNING id""",
                    installed_id,
                    tenant_id,
                    user.id,
                    document,
                    user.id,
                    UUID(source_id),
                    version,
                    now,
                )
                await conn.execute(
                    """INSERT INTO skillbuilder_events
                       (skill_id,event_type,actor_id,source_version,note)
                       VALUES ($1,'copied',$2,$3,$4)""",
                    installed_id,
                    user.id,
                    version,
                    f"Copied from marketplace listing {listing_id}",
                )
                await conn.execute(
                    """INSERT INTO asset_marketplace_installs
                       (id,listing_id,tenant_id,installed_by,asset_type,source_id,
                        source_version,digest,status,idempotency_key,installed_asset_id,
                        installed_snapshot,installed_at)
                       VALUES ($1,$2,$3,$4,'skill',$5,$6,$7,'installed',$8,$9,$10::jsonb,$11)""",
                    install_id,
                    listing_id,
                    tenant_id,
                    user.id,
                    source_id,
                    str(version),
                    source["digest"],
                    idempotency_key,
                    str(row["id"]),
                    json.dumps(listing["snapshot"], separators=(",", ":")),
                    now,
                )
            return {
                "install_id": str(install_id),
                "listing_id": str(listing_id),
                "type": "skill",
                "source": source,
                "installed_asset": {"id": str(installed_id), "type": "skill"},
                "installed_at": now.isoformat(),
            }
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="Marketplace installation is unavailable"
            ) from exc


SKILL_ADAPTER = SkillMarketplaceAdapter()
ADAPTERS: dict[str, MarketplaceSourceAdapter] = {"skill": SKILL_ADAPTER}


async def _present_listing(
    listing: dict[str, Any], user: CurrentUser, *, detail: bool = False
) -> dict[str, Any]:
    adapter = ADAPTERS.get(listing["type"])
    if adapter is None:
        raise HTTPException(status_code=404, detail="Marketplace listing not found")
    capabilities = await adapter.effective_capabilities(
        user=user, source_id=listing["source"]["id"]
    )
    if not capabilities["public"]:
        raise HTTPException(status_code=404, detail="Marketplace listing not found")
    result = {key: value for key, value in listing.items() if key != "snapshot"}
    result["effective_capabilities"] = capabilities
    result["can_withdraw"] = listing["publisher"]["id"] == user.id
    if capabilities["view"]:
        result["snapshot"] = listing["snapshot"]
    return result


@router.post("/listings", status_code=201)
async def publish_listing(
    payload: PublishListing, user: CurrentUser = USER_DEPENDENCY
) -> dict[str, Any]:
    _require_enabled()
    tenant_id = _tenant(user)
    adapter = ADAPTERS[payload.source.type]
    source = await adapter.publish_snapshot(
        user=user,
        tenant_id=tenant_id,
        source_id=payload.source.id,
        version=payload.source.version,
    )
    metadata = payload.metadata
    listing = await MarketplaceStore.create_listing(
        source_id=source["id"],
        source_version=source["version"],
        digest=source["digest"],
        publisher_id=user.id,
        publisher_display_name=_display_name(user),
        title=(metadata.title if metadata and metadata.title else source["title"]),
        summary=(
            metadata.summary
            if metadata and metadata.summary is not None
            else source["summary"]
        ),
        tags=(
            metadata.tags if metadata and metadata.tags is not None else source["tags"]
        ),
        source_capabilities=source["source_capabilities"],
        required_configuration=source["required_configuration"],
        snapshot=source["snapshot"],
    )
    return await _present_listing(listing, user, detail=True)


@router.get("/listings")
async def list_listings(
    type: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=120),
    cursor: str | None = Query(default=None),
    limit: int = Query(default=24, ge=1, le=100),
    user: CurrentUser = USER_DEPENDENCY,
) -> dict[str, Any]:
    _require_enabled()
    if type not in (None, "skill"):
        raise HTTPException(
            status_code=400, detail="Unsupported Marketplace asset type"
        )
    items, next_cursor = await MarketplaceStore.list_listings(
        query=q.strip() if q and q.strip() else None,
        limit=limit,
        cursor=cursor,
    )
    return {
        "items": [await _present_listing(item, user) for item in items],
        "next_cursor": next_cursor,
    }


@router.get("/listings/{listing_id}")
async def get_listing(
    listing_id: UUID, user: CurrentUser = USER_DEPENDENCY
) -> dict[str, Any]:
    _require_enabled()
    listing = await MarketplaceStore.get_listing(listing_id)
    if listing is None:
        raise HTTPException(status_code=404, detail="Marketplace listing not found")
    return await _present_listing(listing, user, detail=True)


@router.post("/listings/{listing_id}/installs", status_code=201)
async def install_listing(
    listing_id: UUID,
    _payload: InstallRequest,
    user: CurrentUser = USER_DEPENDENCY,
    idempotency_key: UUID = IDEMPOTENCY_HEADER,
) -> dict[str, Any]:
    _require_enabled()
    tenant_id = _tenant(user)
    replay = await MarketplaceStore.get_install_replay(
        listing_id=listing_id,
        tenant_id=tenant_id,
        user_id=user.id,
        idempotency_key=idempotency_key,
    )
    if replay is not None:
        return replay
    listing = await MarketplaceStore.get_listing(listing_id)
    if listing is None:
        raise HTTPException(status_code=404, detail="Marketplace listing not found")
    adapter = ADAPTERS.get(listing["type"])
    if adapter is None:
        raise HTTPException(status_code=404, detail="Marketplace listing not found")
    return await adapter.install(
        listing=listing,
        user=user,
        tenant_id=tenant_id,
        idempotency_key=idempotency_key,
    )


@router.delete("/listings/{listing_id}", status_code=status.HTTP_204_NO_CONTENT)
async def withdraw_listing(
    listing_id: UUID, user: CurrentUser = USER_DEPENDENCY
) -> Response:
    _require_enabled()
    withdrawn = await MarketplaceStore.withdraw(listing_id, user.id)
    if not withdrawn:
        raise HTTPException(status_code=404, detail="Marketplace listing not found")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/installs")
async def list_installs(
    cursor: str | None = Query(default=None),
    limit: int = Query(default=24, ge=1, le=100),
    user: CurrentUser = USER_DEPENDENCY,
) -> dict[str, Any]:
    _require_enabled()
    items, next_cursor = await MarketplaceStore.list_installs(
        tenant_id=_tenant(user), user_id=user.id, limit=limit, cursor=cursor
    )
    return {"items": items, "next_cursor": next_cursor}
