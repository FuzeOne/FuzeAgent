"""Persistence for published Marketplace snapshots and tenant installs."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from fastapi import HTTPException

try:
    from .database import get_db_connection
except ImportError:  # pragma: no cover - flat orchestrator imports
    from database import get_db_connection


def _decode(value: Any) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except (TypeError, ValueError):
            return value
    return value


def _listing(row: Any) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "type": row["asset_type"],
        "source": {
            "id": row["source_id"],
            "version": (
                int(row["source_version"])
                if row["asset_type"] == "skill"
                else row["source_version"]
            ),
            "digest": str(row["digest"]).strip(),
        },
        "visibility": row["visibility"],
        "status": row["status"],
        "publisher": {
            "id": row["publisher_id"],
            "display_name": row["publisher_display_name"],
        },
        "title": row["title"],
        "summary": row["summary"],
        "tags": _decode(row["tags"]) or [],
        "source_capabilities": _decode(row["source_capabilities"]) or {},
        "required_configuration": _decode(row["required_configuration"]) or [],
        "compatibility": _decode(row["compatibility"]) or {},
        "scan": _decode(row["scan"]) or {"status": "unavailable"},
        "snapshot": _decode(row["snapshot"]) or {},
        "published_at": row["published_at"].isoformat(),
        "withdrawn_at": (
            row["withdrawn_at"].isoformat() if row["withdrawn_at"] else None
        ),
    }


class MarketplaceStore:
    """Database-only adapter; caller authorization belongs in the router."""

    @staticmethod
    async def create_listing(
        *,
        source_id: str,
        source_version: int,
        digest: str,
        publisher_id: str,
        publisher_display_name: str,
        title: str,
        summary: str,
        tags: list[str],
        source_capabilities: dict[str, bool],
        required_configuration: list[dict[str, Any]],
        snapshot: dict[str, Any],
    ) -> dict[str, Any]:
        listing_id = uuid4()
        try:
            async with get_db_connection() as conn:
                row = await conn.fetchrow(
                    """INSERT INTO asset_marketplace_listings
                       (id, asset_type, source_id, source_version, digest, visibility,
                        publisher_id, publisher_display_name, title, summary, tags,
                        source_capabilities, required_configuration, compatibility,
                        scan, snapshot)
                       VALUES ($1, 'skill', $2, $3, $4, 'public', $5, $6, $7, $8,
                               $9::jsonb, $10::jsonb, $11::jsonb, '{}'::jsonb,
                               '{\"status\":\"not_scanned\",\"scanner\":null,\"scanned_at\":null}'::jsonb,
                               $12::jsonb)
                       RETURNING *""",
                    listing_id,
                    source_id,
                    str(source_version),
                    digest,
                    publisher_id,
                    publisher_display_name,
                    title,
                    summary,
                    json.dumps(tags, separators=(",", ":")),
                    json.dumps(source_capabilities, separators=(",", ":")),
                    json.dumps(required_configuration, separators=(",", ":")),
                    json.dumps(snapshot, separators=(",", ":")),
                )
            return _listing(row)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="Marketplace storage unavailable"
            ) from exc

    @staticmethod
    async def list_listings(
        *,
        query: str | None,
        limit: int,
        cursor: str | None,
    ) -> tuple[list[dict[str, Any]], str | None]:
        try:
            after = UUID(cursor) if cursor else None
            async with get_db_connection() as conn:
                rows = await conn.fetch(
                    """SELECT * FROM asset_marketplace_listings
                       WHERE status='published'
                         AND visibility='public'
                         AND EXISTS (SELECT 1 FROM skill_shares sh
                                     WHERE sh.skill_id=asset_marketplace_listings.source_id::uuid
                                       AND sh.target_type='public' AND sh.revoked_at IS NULL)
                         AND EXISTS (SELECT 1 FROM skillbuilder_skills s
                                     WHERE s.id=asset_marketplace_listings.source_id::uuid
                                       AND s.state NOT IN ('archived','deleted'))
                         AND ($1::text IS NULL OR title ILIKE '%' || $1 || '%'
                              OR summary ILIKE '%' || $1 || '%'
                              OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(tags) AS tag(value)
                                         WHERE value ILIKE '%' || $1 || '%'))
                         AND ($2::uuid IS NULL OR (published_at, id) <
                              (SELECT published_at, id FROM asset_marketplace_listings WHERE id=$2))
                       ORDER BY published_at DESC, id DESC LIMIT $3""",
                    query,
                    after,
                    limit + 1,
                )
            has_more = len(rows) > limit
            items = [_listing(row) for row in rows[:limit]]
            return items, (items[-1]["id"] if has_more and items else None)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid cursor") from exc
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="Marketplace storage unavailable"
            ) from exc

    @staticmethod
    async def get_listing(listing_id: UUID) -> dict[str, Any] | None:
        try:
            async with get_db_connection() as conn:
                row = await conn.fetchrow(
                    """SELECT * FROM asset_marketplace_listings
                       WHERE id=$1 AND status='published' AND visibility='public'
                         AND EXISTS (SELECT 1 FROM skill_shares sh
                                     WHERE sh.skill_id=asset_marketplace_listings.source_id::uuid
                                       AND sh.target_type='public' AND sh.revoked_at IS NULL)
                         AND EXISTS (SELECT 1 FROM skillbuilder_skills s
                                     WHERE s.id=asset_marketplace_listings.source_id::uuid
                                       AND s.state NOT IN ('archived','deleted'))""",
                    listing_id,
                )
            return _listing(row) if row else None
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="Marketplace storage unavailable"
            ) from exc

    @staticmethod
    async def get_install_replay(
        *, listing_id: UUID, tenant_id: str, user_id: str, idempotency_key: UUID
    ) -> dict[str, Any] | None:
        try:
            async with get_db_connection() as conn:
                row = await conn.fetchrow(
                    """SELECT * FROM asset_marketplace_installs
                       WHERE listing_id=$1 AND tenant_id=$2 AND installed_by=$3
                         AND idempotency_key=$4 AND status='installed'""",
                    listing_id,
                    tenant_id,
                    user_id,
                    idempotency_key,
                )
            if row is None:
                return None
            return {
                "install_id": str(row["id"]),
                "listing_id": str(row["listing_id"]),
                "type": row["asset_type"],
                "source": {
                    "id": row["source_id"],
                    "version": (
                        int(row["source_version"])
                        if row["asset_type"] == "skill"
                        else row["source_version"]
                    ),
                    "digest": str(row["digest"]).strip(),
                },
                "installed_asset": {
                    "id": row["installed_asset_id"],
                    "type": row["asset_type"],
                },
                "installed_at": row["installed_at"].isoformat(),
                "idempotent_replay": True,
            }
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="Marketplace storage unavailable"
            ) from exc

    @staticmethod
    async def withdraw(listing_id: UUID, publisher_id: str) -> bool:
        try:
            async with get_db_connection() as conn:
                result = await conn.execute(
                    """UPDATE asset_marketplace_listings
                       SET status='withdrawn', withdrawn_at=$3
                       WHERE id=$1 AND publisher_id=$2 AND status='published'""",
                    listing_id,
                    publisher_id,
                    datetime.now(UTC),
                )
            return result.endswith("1")
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="Marketplace storage unavailable"
            ) from exc

    @staticmethod
    async def list_installs(
        *, tenant_id: str, user_id: str, limit: int, cursor: str | None
    ) -> tuple[list[dict[str, Any]], str | None]:
        try:
            after = UUID(cursor) if cursor else None
            async with get_db_connection() as conn:
                rows = await conn.fetch(
                    """SELECT * FROM asset_marketplace_installs
                       WHERE tenant_id=$1 AND installed_by=$2
                         AND ($3::uuid IS NULL OR id < $3)
                       ORDER BY id DESC LIMIT $4""",
                    tenant_id,
                    user_id,
                    after,
                    limit + 1,
                )
            has_more = len(rows) > limit
            items = [
                {
                    "install_id": str(row["id"]),
                    "listing_id": str(row["listing_id"]),
                    "type": row["asset_type"],
                    "source": {
                        "id": row["source_id"],
                        "version": (
                            int(row["source_version"])
                            if row["asset_type"] == "skill"
                            else row["source_version"]
                        ),
                        "digest": str(row["digest"]).strip(),
                    },
                    "installed_asset": {
                        "id": row["installed_asset_id"],
                        "type": row["asset_type"],
                    },
                    "installed_at": row["installed_at"].isoformat(),
                }
                for row in rows[:limit]
            ]
            return items, (items[-1]["install_id"] if has_more and items else None)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid cursor") from exc
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="Marketplace storage unavailable"
            ) from exc
