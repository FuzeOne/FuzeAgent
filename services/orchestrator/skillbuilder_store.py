"""Durable PostgreSQL persistence for SkillBuilder drafts and immutable versions."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import asyncpg
from fastapi import HTTPException

try:
    from .database import get_db_connection
except ImportError:  # pragma: no cover - flat test imports
    from database import get_db_connection


class RevisionConflict(Exception):
    def __init__(self, current_revision: int):
        self.current_revision = current_revision


class InvalidLifecycle(Exception):
    pass


def _iso(value: Any) -> str | None:
    return value.isoformat() if isinstance(value, datetime) else value


def _skill(row: Any) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "tenant_id": row["tenant_id"],
        "owner": {"type": row["owner_type"], "id": row["owner_id"]},
        "state": row["state"],
        "revision": int(row["draft_revision"]),
        "document": row["draft_document"],
        "created_by": row["created_by"],
        "updated_by": row["updated_by"],
        "source": (
            {
                "skill_id": str(row["source_skill_id"]),
                "version": int(row["source_version"]),
            }
            if row["source_skill_id"] is not None
            else None
        ),
        "created_at": _iso(row["created_at"]),
        "updated_at": _iso(row["updated_at"]),
    }


class SkillBuilderStore:
    """DB-only store. Any connectivity/query failure is returned as HTTP 503."""

    @staticmethod
    async def create(
        *,
        tenant_id: str,
        owner_type: str,
        owner_id: str,
        user_id: str,
        document: str,
        source_skill_id: UUID | None = None,
        source_version: int | None = None,
    ) -> dict[str, Any]:
        skill_id = uuid4()
        now = datetime.now(UTC)
        try:
            async with get_db_connection() as conn, conn.transaction():
                row = await conn.fetchrow(
                    """INSERT INTO skillbuilder_skills
                           (id, tenant_id, owner_type, owner_id, state, draft_document,
                            draft_revision, created_by, updated_by, source_skill_id, source_version, created_at, updated_at)
                           VALUES ($1,$2,$3,$4,'draft',$5,1,$6,$6,$7,$8,$9,$9) RETURNING *""",
                    skill_id,
                    tenant_id,
                    owner_type,
                    owner_id,
                    document,
                    user_id,
                    source_skill_id,
                    source_version,
                    now,
                )
                await conn.execute(
                    "INSERT INTO skillbuilder_events (skill_id,event_type,actor_id,source_version,note) VALUES ($1,$2,$3,$4,$5)",
                    skill_id,
                    "copied" if source_skill_id else "created",
                    user_id,
                    source_version,
                    f"Copied from skill {source_skill_id}" if source_skill_id else None,
                )
            return _skill(row)
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc

    @staticmethod
    async def get(skill_id: UUID, tenant_id: str) -> dict[str, Any] | None:
        try:
            async with get_db_connection() as conn:
                row = await conn.fetchrow(
                    "SELECT * FROM skillbuilder_skills WHERE id=$1 AND tenant_id=$2 AND state <> 'deleted'",
                    skill_id,
                    tenant_id,
                )
                if row is None:
                    return None
                result = _skill(row)
                version = await conn.fetchval(
                    "SELECT MAX(version) FROM skillbuilder_skill_versions WHERE skill_id=$1",
                    skill_id,
                )
                result["latest_version"] = int(version) if version is not None else None
                return result
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc

    @staticmethod
    async def get_by_id(skill_id: UUID) -> dict[str, Any] | None:
        """Fetch after a DB-derived permission check; supports cross-tenant shares."""
        try:
            async with get_db_connection() as conn:
                row = await conn.fetchrow(
                    "SELECT * FROM skillbuilder_skills WHERE id=$1 AND state <> 'deleted'",
                    skill_id,
                )
                if row is None:
                    return None
                result = _skill(row)
                version = await conn.fetchval(
                    "SELECT MAX(version) FROM skillbuilder_skill_versions WHERE skill_id=$1",
                    skill_id,
                )
                result["latest_version"] = int(version) if version is not None else None
                return result
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc

    @staticmethod
    async def list_owned(
        *,
        tenant_id: str | None,
        owner_type: str,
        owner_id: str,
        limit: int,
        cursor: str | None,
    ) -> tuple[list[dict[str, Any]], str | None]:
        try:
            async with get_db_connection() as conn:
                after = UUID(cursor) if cursor else None
                rows = await conn.fetch(
                    """SELECT s.*,
                              (SELECT MAX(v.version) FROM skillbuilder_skill_versions v WHERE v.skill_id=s.id) AS latest_version
                       FROM skillbuilder_skills s
                       WHERE ($1::text IS NULL OR s.tenant_id=$1)
                         AND s.owner_type=$2 AND s.owner_id=$3 AND s.state NOT IN ('deleted','archived')
                         AND ($4::uuid IS NULL OR s.id < $4)
                       ORDER BY s.id DESC LIMIT $5""",
                    tenant_id,
                    owner_type,
                    owner_id,
                    after,
                    limit + 1,
                )
                has_more = len(rows) > limit
                items = [
                    {
                        **_skill(r),
                        "latest_version": (
                            int(r["latest_version"])
                            if r["latest_version"] is not None
                            else None
                        ),
                    }
                    for r in rows[:limit]
                ]
                return items, (items[-1]["id"] if has_more and items else None)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid cursor") from exc
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc

    @staticmethod
    async def versions(skill_id: UUID) -> list[dict[str, Any]]:
        try:
            async with get_db_connection() as conn:
                rows = await conn.fetch(
                    """SELECT version, document, note, published_by, restored_from, created_at
                       FROM skillbuilder_skill_versions WHERE skill_id=$1 ORDER BY version""",
                    skill_id,
                )
            return [
                {
                    **dict(r),
                    "version": int(r["version"]),
                    "created_at": _iso(r["created_at"]),
                }
                for r in rows
            ]
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc

    @staticmethod
    async def get_version(skill_id: UUID, version: int) -> dict[str, Any] | None:
        try:
            async with get_db_connection() as conn:
                row = await conn.fetchrow(
                    """SELECT version, document, note, published_by, restored_from, created_at
                       FROM skillbuilder_skill_versions WHERE skill_id=$1 AND version=$2""",
                    skill_id,
                    version,
                )
            if row is None:
                return None
            return {
                **dict(row),
                "version": int(row["version"]),
                "created_at": _iso(row["created_at"]),
            }
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc

    @staticmethod
    async def _locked(conn: asyncpg.Connection, skill_id: UUID, tenant_id: str) -> Any:
        row = await conn.fetchrow(
            "SELECT * FROM skillbuilder_skills WHERE id=$1 AND tenant_id=$2 FOR UPDATE",
            skill_id,
            tenant_id,
        )
        if row is None or row["state"] == "deleted":
            raise HTTPException(status_code=404, detail="Skill not found")
        return row

    @staticmethod
    def _check_revision(row: Any, expected_revision: int) -> None:
        if int(row["draft_revision"]) != expected_revision:
            raise RevisionConflict(int(row["draft_revision"]))

    @staticmethod
    async def save_draft(
        skill_id: UUID,
        tenant_id: str,
        user_id: str,
        document: str,
        expected_revision: int,
    ) -> dict[str, Any]:
        try:
            async with get_db_connection() as conn, conn.transaction():
                row = await SkillBuilderStore._locked(conn, skill_id, tenant_id)
                SkillBuilderStore._check_revision(row, expected_revision)
                if row["state"] == "archived":
                    raise InvalidLifecycle("Archived skills cannot be edited")
                updated = await conn.fetchrow(
                    """UPDATE skillbuilder_skills SET draft_document=$2, draft_revision=draft_revision+1,
                             state='draft', updated_by=$3, updated_at=now() WHERE id=$1 RETURNING *""",
                    skill_id,
                    document,
                    user_id,
                )
                await conn.execute(
                    "INSERT INTO skillbuilder_events (skill_id,event_type,actor_id) VALUES ($1,'draft_saved',$2)",
                    skill_id,
                    user_id,
                )
            return _skill(updated)
        except (RevisionConflict, InvalidLifecycle, HTTPException):
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc

    @staticmethod
    async def publish(
        skill_id: UUID,
        tenant_id: str,
        user_id: str,
        expected_revision: int,
        note: str | None,
    ) -> tuple[dict[str, Any], int]:
        try:
            async with get_db_connection() as conn, conn.transaction():
                row = await SkillBuilderStore._locked(conn, skill_id, tenant_id)
                SkillBuilderStore._check_revision(row, expected_revision)
                if row["state"] == "archived":
                    raise InvalidLifecycle("Archived skills cannot be published")
                version = await conn.fetchval(
                    "SELECT COALESCE(MAX(version),0)+1 FROM skillbuilder_skill_versions WHERE skill_id=$1",
                    skill_id,
                )
                await conn.execute(
                    """INSERT INTO skillbuilder_skill_versions
                           (skill_id,version,document,note,published_by,restored_from)
                           VALUES ($1,$2,$3,$4,$5,NULL)""",
                    skill_id,
                    version,
                    row["draft_document"],
                    note,
                    user_id,
                )
                updated = await conn.fetchrow(
                    """UPDATE skillbuilder_skills SET state='published',draft_revision=draft_revision+1,
                             updated_by=$2,updated_at=now() WHERE id=$1 RETURNING *""",
                    skill_id,
                    user_id,
                )
                await conn.execute(
                    "INSERT INTO skillbuilder_events (skill_id,event_type,actor_id,note,source_version) VALUES ($1,'published',$2,$3,$4)",
                    skill_id,
                    user_id,
                    note,
                    version,
                )
            return _skill(updated), int(version)
        except (RevisionConflict, InvalidLifecycle, HTTPException):
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc

    @staticmethod
    async def restore(
        skill_id: UUID,
        tenant_id: str,
        user_id: str,
        version: int,
        note: str,
        mode: str,
        expected_revision: int,
    ) -> tuple[dict[str, Any], int | None]:
        try:
            async with get_db_connection() as conn, conn.transaction():
                row = await SkillBuilderStore._locked(conn, skill_id, tenant_id)
                SkillBuilderStore._check_revision(row, expected_revision)
                if row["state"] == "archived":
                    raise InvalidLifecycle("Archived skills cannot be restored")
                source = await conn.fetchrow(
                    "SELECT document FROM skillbuilder_skill_versions WHERE skill_id=$1 AND version=$2",
                    skill_id,
                    version,
                )
                if source is None:
                    raise HTTPException(
                        status_code=404, detail="Published version not found"
                    )
                new_version = None
                if mode == "publish":
                    new_version = await conn.fetchval(
                        "SELECT COALESCE(MAX(version),0)+1 FROM skillbuilder_skill_versions WHERE skill_id=$1",
                        skill_id,
                    )
                    await conn.execute(
                        """INSERT INTO skillbuilder_skill_versions
                               (skill_id,version,document,note,published_by,restored_from)
                               VALUES ($1,$2,$3,$4,$5,$6)""",
                        skill_id,
                        new_version,
                        source["document"],
                        note,
                        user_id,
                        version,
                    )
                state = "published" if mode == "publish" else "draft"
                updated = await conn.fetchrow(
                    """UPDATE skillbuilder_skills SET draft_document=$2,state=$3,
                             draft_revision=draft_revision+1,updated_by=$4,updated_at=now()
                           WHERE id=$1 RETURNING *""",
                    skill_id,
                    source["document"],
                    state,
                    user_id,
                )
                event_type = (
                    "restored_and_published"
                    if mode == "publish"
                    else "restored_to_draft"
                )
                await conn.execute(
                    "INSERT INTO skillbuilder_events (skill_id,event_type,actor_id,note,source_version) VALUES ($1,$2,$3,$4,$5)",
                    skill_id,
                    event_type,
                    user_id,
                    note,
                    version,
                )
            return _skill(updated), (
                int(new_version) if new_version is not None else None
            )
        except (RevisionConflict, InvalidLifecycle, HTTPException):
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc

    @staticmethod
    async def transition(
        skill_id: UUID,
        tenant_id: str,
        user_id: str,
        expected_revision: int,
        action: str,
    ) -> dict[str, Any]:
        try:
            async with get_db_connection() as conn, conn.transaction():
                row = await SkillBuilderStore._locked(conn, skill_id, tenant_id)
                SkillBuilderStore._check_revision(row, expected_revision)
                if action == "archive":
                    if row["state"] == "archived":
                        raise InvalidLifecycle("Skill is already archived")
                    state = "archived"
                    event_type = "archived"
                elif action == "unarchive":
                    if row["state"] != "archived":
                        raise InvalidLifecycle("Skill is not archived")
                    count = await conn.fetchval(
                        "SELECT COUNT(*) FROM skillbuilder_skill_versions WHERE skill_id=$1",
                        skill_id,
                    )
                    state = "published" if count else "draft"
                    event_type = "unarchived"
                elif action == "delete":
                    state = "deleted"
                    event_type = "soft_deleted"
                else:
                    raise InvalidLifecycle("Invalid lifecycle action")
                updated = await conn.fetchrow(
                    """UPDATE skillbuilder_skills SET state=$2,draft_revision=draft_revision+1,
                             updated_by=$3,updated_at=now(),deleted_at=CASE WHEN $2='deleted' THEN now() ELSE deleted_at END
                           WHERE id=$1 RETURNING *""",
                    skill_id,
                    state,
                    user_id,
                )
                if action == "delete":
                    try:
                        from .skillbuilder_permissions import tombstone_skill_shares
                    except ImportError:
                        try:
                            from skillbuilder_permissions import (
                                tombstone_skill_shares,
                            )
                        except ImportError as exc:
                            raise HTTPException(
                                status_code=503,
                                detail="Share revocation is not available",
                            ) from exc
                    await tombstone_skill_shares(conn, str(skill_id))
                await conn.execute(
                    "INSERT INTO skillbuilder_events (skill_id,event_type,actor_id) VALUES ($1,$2,$3)",
                    skill_id,
                    event_type,
                    user_id,
                )
            return _skill(updated)
        except (RevisionConflict, InvalidLifecycle, HTTPException):
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc

    @staticmethod
    async def events(skill_id: UUID) -> list[dict[str, Any]]:
        try:
            async with get_db_connection() as conn:
                rows = await conn.fetch(
                    """SELECT event_type, actor_id, note, source_version, created_at
                       FROM skillbuilder_events WHERE skill_id=$1 ORDER BY id""",
                    skill_id,
                )
            return [{**dict(r), "created_at": _iso(r["created_at"])} for r in rows]
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail="SkillBuilder storage unavailable"
            ) from exc
