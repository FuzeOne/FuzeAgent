"""Acceptance checks for SkillBuilder's canonical Markdown document contract."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from skillbuilder_document import (  # noqa: E402
    InvalidSkillDocument,
    canonicalize,
    derive_fields,
    parse_document,
)


def test_markdown_frontmatter_round_trip_preserves_unknown_keys_and_body():
    source = """---
name: Release checklist
description: A short checklist
future_metadata:
  nested: [one, two]
custom_fields:
  - id: risk
    name: Risk
    type: single_choice
    value: low
    future_field_setting: preserve-me
    options:
      - {id: low, label: Low}
      - {id: medium, label: Medium}
      - {id: high, label: High}
---
## Instructions

Keep every required check visible.
"""

    metadata, body = parse_document(source)
    result = canonicalize(metadata, body)
    actual_metadata, actual_body = parse_document(result)

    assert actual_metadata == metadata
    assert actual_metadata["future_metadata"] == {"nested": ["one", "two"]}
    assert actual_metadata["custom_fields"] == metadata["custom_fields"]
    assert actual_metadata["custom_fields"][0]["future_field_setting"] == "preserve-me"
    assert actual_body == body
    assert derive_fields(result)["name"] == "Release checklist"


@pytest.mark.parametrize(
    "document",
    [
        "name: no frontmatter delimiters\nbody",
        "---\nname: [unterminated\n---\nbody",
        "---\n- not\n- a mapping\n---\nbody",
        "---\ndescription: no name\n---\nbody",
        "---\nname: 42\n---\nbody",
        "---\nname: Good\ntags: one-string\n---\nbody",
    ],
)
def test_malformed_or_invalid_guided_fields_are_rejected(document):
    with pytest.raises(InvalidSkillDocument):
        parse_document(document)


def test_frontmatter_round_trip_does_not_silently_normalize_unknown_yaml_values():
    source = """---
name: YAML-safe values
unknown: !!python/object/apply:os.system ['echo unsafe']
---
body
"""

    with pytest.raises(InvalidSkillDocument):
        parse_document(source)


@pytest.mark.parametrize(
    "field",
    [
        {"id": "text", "name": "Text", "type": "text", "value": "hello"},
        {"id": "number", "name": "Number", "type": "number", "value": 2.5},
        {"id": "boolean", "name": "Boolean", "type": "boolean", "value": False},
        {"id": "date", "name": "Date", "type": "date", "value": "2026-12-28"},
        {
            "id": "single",
            "name": "Single choice",
            "type": "single_choice",
            "options": [{"id": "option-a", "label": "Option A"}],
            "value": "option-a",
        },
        {
            "id": "multi",
            "name": "Multiple choice",
            "type": "multi_choice",
            "options": [{"id": "option-a", "label": "Option A"}],
            "value": ["option-a"],
        },
        {
            "id": "link",
            "name": "Link",
            "type": "link",
            "value": "https://example.test/path",
        },
    ],
)
def test_valid_typed_custom_field_values_are_accepted(field):
    metadata = {"name": "Typed fields", "custom_fields": [field]}
    assert parse_document(canonicalize(metadata, "body"))[0]["custom_fields"] == [field]


@pytest.mark.parametrize(
    "field",
    [
        {"id": "text", "name": "Text", "type": "text", "value": 5},
        {"id": "number", "name": "Number", "type": "number", "value": True},
        {"id": "boolean", "name": "Boolean", "type": "boolean", "value": "false"},
        {"id": "date", "name": "Date", "type": "date", "value": "2026-02-30"},
        {
            "id": "single",
            "name": "Single choice",
            "type": "single_choice",
            "options": [{"id": "option-a", "label": "Option A"}],
            "value": "Option A",
        },
        {
            "id": "multi",
            "name": "Multiple choice",
            "type": "multi_choice",
            "options": [{"id": "option-a", "label": "Option A"}],
            "value": ["option-a", "unknown"],
        },
        {"id": "link", "name": "Link", "type": "link", "value": "javascript:alert(1)"},
        {"id": "required", "name": "Required", "type": "text", "required": True},
    ],
)
def test_invalid_typed_custom_field_values_are_rejected(field):
    with pytest.raises(InvalidSkillDocument):
        parse_document(
            canonicalize({"name": "Invalid field", "custom_fields": [field]}, "body")
        )
