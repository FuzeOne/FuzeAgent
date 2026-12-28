import pytest

from services.orchestrator.skillbuilder_document import (
    InvalidSkillDocument,
    canonicalize,
    derive_fields,
    parse_document,
)


def test_parse_projects_guided_fields_and_preserves_unknown_frontmatter():
    source = "---\nname: Example\ndescription: Short\nfuture_key:\n  enabled: true\n---\nDo the work.\n"
    metadata, body = parse_document(source)
    assert metadata["future_key"] == {"enabled": True}
    assert body == "Do the work.\n"
    assert derive_fields(source) == {
        "name": "Example",
        "description": "Short",
        "instructions": "Do the work.\n",
    }
    assert parse_document(canonicalize(metadata, body))[0]["future_key"] == {
        "enabled": True
    }


@pytest.mark.parametrize(
    "field",
    [
        {"id": "d", "name": "Date", "type": "date", "value": "2026-02-30"},
        {"id": "u", "name": "URL", "type": "link", "value": "javascript:alert(1)"},
        {
            "id": "c",
            "name": "Choice",
            "type": "single_choice",
            "options": [{"id": "a", "label": "A"}],
            "value": "missing",
        },
        {"id": "n", "name": "Number", "type": "number", "value": True},
    ],
)
def test_rejects_invalid_typed_fields(field):
    import yaml

    rendered = yaml.safe_dump([field], sort_keys=False)
    with pytest.raises(InvalidSkillDocument):
        parse_document(f"---\nname: Example\ncustom_fields:\n{rendered}---\n")


def test_rejects_malformed_frontmatter():
    with pytest.raises(InvalidSkillDocument):
        parse_document("---\nname: [broken\n---\nbody")


def test_safe_load_keeps_yaml_dates_as_json_safe_iso_strings():
    source = "---\nname: Example\ncreated: 2026-01-02\ncustom_fields:\n"
    source += "  - id: release_date\n    name: Release date\n    type: date\n"
    source += "    value: 2026-01-03\n---\nBody\n"

    metadata, _ = parse_document(source)

    assert metadata["created"] == "2026-01-02"
    assert metadata["custom_fields"][0]["value"] == "2026-01-03"


def test_rejects_python_object_tags_in_frontmatter():
    source = "---\nname: Example\npayload: !!python/object/apply:os.system ['true']\n---\nBody\n"

    with pytest.raises(InvalidSkillDocument, match="invalid YAML"):
        parse_document(source)


def test_rejects_cyclic_yaml_aliases():
    source = "---\nname: Example\nloop: &loop [*loop]\n---\nBody\n"

    with pytest.raises(InvalidSkillDocument, match="cyclic YAML aliases"):
        parse_document(source)


def test_bounds_expansion_of_shared_yaml_aliases():
    lines = ["---", "name: Example", "value0: &value0 [leaf]"]
    lines.extend(
        f"value{index}: &value{index} [*value{index - 1}, *value{index - 1}]"
        for index in range(1, 18)
    )

    with pytest.raises(InvalidSkillDocument, match="too many aliased values"):
        parse_document("\n".join([*lines, "---", "Body", ""]))
