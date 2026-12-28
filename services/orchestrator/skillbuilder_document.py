"""Canonical SkillBuilder Markdown/frontmatter parsing and field projection."""

from __future__ import annotations

import math
import re
from datetime import date, datetime
from typing import Any
from urllib.parse import urlsplit

import yaml

_FRONTMATTER = re.compile(r"\A---\r?\n(.*?)\r?\n---(?:\r?\n|\Z)(.*)\Z", re.DOTALL)
_GUIDED_KEYS = (
    "name",
    "description",
    "instructions",
    "tags",
    "category",
    "icon",
    "custom_fields",
)
_MAX_FRONTMATTER_DEPTH = 100
_MAX_FRONTMATTER_NODES = 20_000


class InvalidSkillDocument(ValueError):
    """The submitted canonical Markdown document cannot be safely interpreted."""


def parse_document(document: str) -> tuple[dict[str, Any], str]:
    if not isinstance(document, str) or len(document) > 1_000_000:
        raise InvalidSkillDocument("document must be text no larger than 1 MB")
    match = _FRONTMATTER.match(document)
    if not match:
        raise InvalidSkillDocument("document must start with YAML frontmatter")
    try:
        metadata = _normalize_yaml_dates(yaml.safe_load(match.group(1)))
    except (yaml.YAMLError, RecursionError) as exc:
        raise InvalidSkillDocument("frontmatter contains invalid YAML") from exc
    if not isinstance(metadata, dict):
        raise InvalidSkillDocument("frontmatter must be a mapping")
    if not isinstance(metadata.get("name"), str) or not metadata["name"].strip():
        raise InvalidSkillDocument("frontmatter name is required")
    body = match.group(2)
    instructions = metadata.get("instructions", body)
    if not isinstance(instructions, str):
        raise InvalidSkillDocument("instructions must be text")
    for key in ("description", "category", "icon"):
        if (
            key in metadata
            and metadata[key] is not None
            and not isinstance(metadata[key], str)
        ):
            raise InvalidSkillDocument(f"{key} must be text")
    if "tags" in metadata and (
        not isinstance(metadata["tags"], list)
        or not all(isinstance(x, str) for x in metadata["tags"])
    ):
        raise InvalidSkillDocument("tags must be a list of text values")
    if "custom_fields" in metadata and not isinstance(
        metadata["custom_fields"], (list, dict)
    ):
        raise InvalidSkillDocument("custom_fields must be a list or mapping")
    if isinstance(metadata.get("custom_fields"), list):
        validate_custom_fields(metadata["custom_fields"])
    return metadata, body


def _normalize_yaml_dates(value: Any) -> Any:
    """Keep safe-loaded YAML timestamps JSON-safe and stable as ISO strings."""
    state = {"active": set(), "nodes": 0}
    return _normalize_yaml_value(value, state, 0)


def _normalize_yaml_value(value: Any, state: dict[str, Any], depth: int) -> Any:
    state["nodes"] += 1
    if state["nodes"] > _MAX_FRONTMATTER_NODES:
        raise InvalidSkillDocument("frontmatter contains too many aliased values")
    if depth > _MAX_FRONTMATTER_DEPTH:
        raise InvalidSkillDocument("frontmatter nesting is too deep")
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, (dict, list)):
        identity = id(value)
        if identity in state["active"]:
            raise InvalidSkillDocument("cyclic YAML aliases are not supported")
        state["active"].add(identity)
        try:
            if isinstance(value, dict):
                return {
                    _normalize_yaml_value(key, state, depth + 1): _normalize_yaml_value(
                        item, state, depth + 1
                    )
                    for key, item in value.items()
                }
            return [_normalize_yaml_value(item, state, depth + 1) for item in value]
        finally:
            state["active"].remove(identity)
    return value


def validate_custom_fields(fields: list[Any]) -> None:
    """Validate copied catalog definitions and their optional typed values."""
    seen: set[str] = set()
    for field in fields:
        if not isinstance(field, dict):
            raise InvalidSkillDocument("each custom field must be a mapping")
        field_id = field.get("id")
        name = field.get("name")
        kind = field.get("type")
        if not isinstance(field_id, str) or not field_id.strip() or field_id in seen:
            raise InvalidSkillDocument("custom field IDs must be unique non-empty text")
        seen.add(field_id)
        if not isinstance(name, str) or not name.strip():
            raise InvalidSkillDocument("custom field name is required")
        if kind not in {
            "text",
            "number",
            "boolean",
            "date",
            "single_choice",
            "multi_choice",
            "link",
        }:
            raise InvalidSkillDocument("unsupported custom field type")
        if "required" in field and not isinstance(field["required"], bool):
            raise InvalidSkillDocument("custom field required must be boolean")
        options = field.get("options", [])
        if kind in {"single_choice", "multi_choice"}:
            if not isinstance(options, list) or not options:
                raise InvalidSkillDocument("choice fields require non-empty options")
            option_ids: set[str] = set()
            for option in options:
                if (
                    not isinstance(option, dict)
                    or not isinstance(option.get("id"), str)
                    or not isinstance(option.get("label"), str)
                ):
                    raise InvalidSkillDocument(
                        "choice options require text id and label"
                    )
                if option["id"] in option_ids:
                    raise InvalidSkillDocument("choice option IDs must be unique")
                option_ids.add(option["id"])
        if "value" not in field or field["value"] is None:
            if field.get("required"):
                raise InvalidSkillDocument(f"custom field {field_id} is required")
            continue
        value = field["value"]
        if kind == "text" and not isinstance(value, str):
            raise InvalidSkillDocument(f"custom field {field_id} must be text")
        if kind == "number" and (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
        ):
            raise InvalidSkillDocument(
                f"custom field {field_id} must be a finite number"
            )
        if kind == "boolean" and not isinstance(value, bool):
            raise InvalidSkillDocument(f"custom field {field_id} must be boolean")
        if kind == "date":
            if not isinstance(value, str):
                raise InvalidSkillDocument(
                    f"custom field {field_id} must be an ISO date"
                )
            try:
                if date.fromisoformat(value).isoformat() != value:
                    raise ValueError
            except ValueError as exc:
                raise InvalidSkillDocument(
                    f"custom field {field_id} must be an ISO date"
                ) from exc
        if kind == "link":
            if not isinstance(value, str):
                raise InvalidSkillDocument(
                    f"custom field {field_id} must be an HTTP or HTTPS URL"
                )
            parsed = urlsplit(value)
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.netloc
                or parsed.username
                or parsed.password
            ):
                raise InvalidSkillDocument(
                    f"custom field {field_id} must be an HTTP or HTTPS URL"
                )
        if kind == "single_choice" and (
            not isinstance(value, str) or value not in option_ids
        ):
            raise InvalidSkillDocument(
                f"custom field {field_id} must select a known option ID"
            )
        if kind == "multi_choice" and (
            not isinstance(value, list)
            or not all(isinstance(x, str) and x in option_ids for x in value)
            or len(set(value)) != len(value)
        ):
            raise InvalidSkillDocument(
                f"custom field {field_id} must contain unique known option IDs"
            )


def derive_fields(document: str) -> dict[str, Any]:
    metadata, body = parse_document(document)
    fields = {key: metadata[key] for key in _GUIDED_KEYS if key in metadata}
    fields.setdefault("instructions", body)
    return fields


def canonicalize(metadata: dict[str, Any], body: str) -> str:
    """Serialize without dropping unknown frontmatter keys or Markdown body."""
    try:
        rendered = yaml.safe_dump(
            metadata, allow_unicode=True, sort_keys=False, default_flow_style=False
        ).rstrip()
    except yaml.YAMLError as exc:
        raise InvalidSkillDocument("frontmatter contains unsupported values") from exc
    return f"---\n{rendered}\n---\n{body}"
