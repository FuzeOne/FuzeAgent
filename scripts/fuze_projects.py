#!/usr/bin/env python3
"""
fuze-projects — the one reader of `layout` / `projects[]` in `.fuze/manifest.json` (baseline v2).

WHY THIS EXISTS. Every gate, reconciler and router in the family was written against a
manifest that describes ONE product: one expert, one identity namespace, one runner, one
CODEOWNERS owner. A repository that holds several products (`layout: monorepo`) breaks that
assumption in every one of those places at once, and the failure is silent — a gate that
reads the root `identity.namespace` of a monorepo finds none and passes, or worse, checks
every product against one product's namespace. So the question "which products does this
repository hold, and which one owns this path?" is answered HERE, once, and everything else
asks.

THE v1 CONTRACT. A manifest with no `layout` (or `layout: single`) is the v1 shape and is
presented as a repository with exactly ONE project rooted at `.`, built from the root keys
(`expert`, `expertMonitors`, `identity`, `ci.runner`, `class`). Every caller can therefore
loop over `projects()` unconditionally and a v1 repository does exactly what it did before:
one iteration, at the root, with the root's values. That is the property the v2 tests pin.

STANDALONE ON PURPOSE. Like every scripts/gate_*.py this is installed into consuming repos
as a single file with no third-party imports (see gate_manifest._rel for the rationale), so
workflows can call it before any dependency is installed. The bootstrap library imports it
too (lib/manifest.py), so the installer and the gates cannot disagree about the layout.

CLI (exit 0 = ok, 1 = invalid manifest / violations, 2 = usage):
  fuze_projects.py list      [--root DIR] [--json]
  fuze_projects.py validate  [--root DIR]
  fuze_projects.py owner-of  [--root DIR] PATH...
  fuze_projects.py route     [--root DIR] [--paths-from FILE|-]          (JSON: project -> paths)
  fuze_projects.py matrix    [--root DIR] [--paths-from FILE|-] [--all]  (GitHub Actions matrix JSON)
  fuze_projects.py codeowners [--root DIR]
  fuze_projects.py run       [--root DIR] [--paths-from FILE|-] -- CMD ARGS...
        Runs CMD once per project (or once per AFFECTED project with --paths-from), with the
        placeholders {path} {name} {namespace} {expert} {runner} {root} substituted and the
        project directory as the working directory. Exits non-zero if ANY run failed, after
        running all of them — one product's failure must not hide another's.
"""
import json
import os
import posixpath
import re
import subprocess
import sys

MANIFEST_REL = os.path.join(".fuze", "manifest.json")
SINGLE = "single"
MONOREPO = "monorepo"
#: The root `*` owner when a manifest names none — the canonical community-templates/CODEOWNERS.
DEFAULT_OWNERS = ("@izzywdev",)
#: The current FuzeOne organization ARC pool for monorepo jobs unless a project overrides it.
#: Keep aligned with governance/monorepo-mode.md and runner_pool.py.
MONOREPO_RUNNER = "low-priority-runner"
ROOT_BUCKET = "(root)"

_NAME_RE = re.compile(r"^[a-z][a-z0-9-]*$")
_NS_RE = re.compile(r"^[a-z][a-z0-9]*$")


# --------------------------------------------------------------------------- loading


def load_manifest(root="."):
    """The manifest as a dict, or {} when absent/unreadable (a gate decides what that means)."""
    path = os.path.join(root, MANIFEST_REL)
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def layout(manifest):
    """'monorepo' or 'single'. Absent means single: every v1 manifest has no `layout` key."""
    return MONOREPO if (manifest or {}).get("layout") == MONOREPO else SINGLE


def is_monorepo(manifest):
    return layout(manifest) == MONOREPO


def _norm_path(p):
    p = str(p or "").replace("\\", "/").strip()
    while p.startswith("./"):
        p = p[2:]
    p = p.strip("/")
    return p or "."


def _short_name(repo):
    return str(repo or "").split("/")[-1].lower()


def _runner_of(manifest):
    ci = manifest.get("ci")
    return ci.get("runner") if isinstance(ci, dict) else None


def projects(manifest):
    """Every project, normalized, in manifest order.

    Each entry: name, path ('.' for a single-layout repo), namespace, identity, expert,
    expertMonitors (as declared — project-relative), monitorPaths (repo-relative), runner,
    class, owners, raw (the manifest's own dict for it).
    """
    manifest = manifest or {}
    if not is_monorepo(manifest):
        identity = manifest.get("identity") if isinstance(manifest.get("identity"), dict) else {}
        monitors = [m for m in manifest.get("expertMonitors", []) if isinstance(m, str)]
        return [{
            "name": _short_name(manifest.get("repo")) or "root",
            "path": ".",
            "namespace": str(identity.get("namespace", "") or ""),
            "identity": identity,
            "expert": manifest.get("expert"),
            "expertMonitors": monitors,
            "monitorPaths": [_norm_path(m) + ("/" if m.endswith("/") else "") for m in monitors],
            "runner": _runner_of(manifest),
            "class": manifest.get("class"),
            "owners": list(manifest.get("owners") or DEFAULT_OWNERS),
            "raw": manifest,
        }]
    out = []
    root_owners = list(manifest.get("owners") or DEFAULT_OWNERS)
    for raw in manifest.get("projects") or []:
        if not isinstance(raw, dict):
            continue
        path = _norm_path(raw.get("path"))
        identity = raw.get("identity") if isinstance(raw.get("identity"), dict) else {}
        monitors = [m for m in raw.get("expertMonitors", []) if isinstance(m, str)]
        out.append({
            "name": raw.get("name") or posixpath.basename(path),
            "path": path,
            "namespace": str(identity.get("namespace", "") or ""),
            "identity": identity,
            "expert": raw.get("expert"),
            "expertMonitors": monitors,
            "monitorPaths": [posixpath.join(path, _norm_path(m)) + ("/" if m.endswith("/") else "")
                             for m in monitors],
            "runner": raw.get("runner") or _runner_of(manifest) or MONOREPO_RUNNER,
            "class": raw.get("class"),
            "owners": list(raw.get("owners") or root_owners),
            "raw": raw,
        })
    return out


def experts(manifest):
    """Every expert this repository AUTHORS (root expert plus each project's)."""
    names = []
    if (manifest or {}).get("expert"):
        names.append(manifest["expert"])
    for p in projects(manifest):
        if p["expert"] and p["expert"] not in names:
            names.append(p["expert"])
    return names


# --------------------------------------------------------------------------- validation


def _contains(parent, child):
    return parent == "." or child == parent or child.startswith(parent + "/")


def validate(manifest):
    """Semantic rules JSON Schema cannot express. Returns a list of violation strings.

    Runs on every manifest; a v1 manifest yields only the v1-shaped checks (none, today), so
    the gate's behaviour on the fleet is unchanged.
    """
    manifest = manifest or {}
    out = []
    lay = manifest.get("layout")
    if lay is not None and lay not in (SINGLE, MONOREPO):
        out.append(f"layout — {lay!r} is not one of ['single', 'monorepo']")
        return out
    if not is_monorepo(manifest):
        if "projects" in manifest:
            out.append("projects — declared without `layout: monorepo`; a single-layout "
                       "manifest describes ONE product at the root. Add `\"layout\": "
                       "\"monorepo\"` or remove `projects`.")
        if not manifest.get("expert"):
            out.append("expert — a single-layout manifest must declare its expert")
        return out

    raw = manifest.get("projects")
    if not isinstance(raw, list) or not raw:
        out.append("projects — `layout: monorepo` requires a non-empty `projects` array")
        return out

    root_class = manifest.get("class")
    seen_names, seen_paths, seen_ns, seen_experts = {}, {}, {}, {}
    classes = set()
    for i, p in enumerate(projects(manifest)):
        where = f"projects/{i}"
        rawp = p["raw"]
        if not rawp.get("path") or p["path"] == ".":
            out.append(f"{where}/path — a project must live in a subdirectory, not the root")
        elif ".." in p["path"].split("/") or str(rawp.get("path", "")).startswith("/"):
            out.append(f"{where}/path — {rawp.get('path')!r} must be repository-relative "
                       "with no '..' segments")
        if not _NAME_RE.match(str(p["name"])):
            out.append(f"{where}/name — {p['name']!r} must match ^[a-z][a-z0-9-]*$")
        for key, seen, val in (("name", seen_names, p["name"]), ("path", seen_paths, p["path"]),
                               ("identity.namespace", seen_ns, p["namespace"]),
                               ("expert", seen_experts, p["expert"])):
            if not val:
                continue
            if val in seen:
                out.append(f"{where}/{key} — {val!r} is also declared by projects/{seen[val]}; "
                           "it must be unique within the repository")
            else:
                seen[val] = i
        if not p["namespace"]:
            out.append(f"{where}/identity.namespace — every project declares its own "
                       "namespace (identifier-standard.md 2); it is never derived from the path")
        elif not _NS_RE.match(p["namespace"]):
            out.append(f"{where}/identity.namespace — {p['namespace']!r} must match ^[a-z][a-z0-9]*$")
        if not p["expert"]:
            out.append(f"{where}/expert — every project declares its own expert")
        for m in p["expertMonitors"]:
            if m.startswith("/") or ".." in m.replace("\\", "/").split("/"):
                out.append(f"{where}/expertMonitors — {m!r} must be relative to the project "
                           "path, with no leading '/' and no '..'")
        classes.add(p["class"])
        if p["class"] != root_class:
            out.append(f"{where}/class — {p['class']!r} differs from the repository's class "
                       f"{root_class!r}; a repository has ONE visibility "
                       "(governance/repo-classes.md rule 3)")
    if len(classes) > 1:
        out.append("projects — mixed `class` values "
                   f"({', '.join(sorted(str(c) for c in classes))}); a monorepo holds products "
                   "of one class only. Keep an oss-public product in its own repository.")

    paths = sorted(seen_paths)
    for a in paths:
        for b in paths:
            if a != b and _contains(a, b):
                out.append(f"projects — path {b!r} is nested inside {a!r}; every file must have "
                           "exactly one owning project")
    return out


# --------------------------------------------------------------------------- routing


def project_for_path(manifest, path):
    """The project owning `path` (longest-prefix match), or None for a monorepo path no
    project owns (root tooling, governance/, .github/). A single-layout repository's one
    project owns every path."""
    path = _norm_path(path)
    best = None
    for p in projects(manifest):
        if _contains(p["path"], path):
            if best is None or len(p["path"]) > len(best["path"]):
                best = p
    return best


def route(manifest, paths):
    """{project name or ROOT_BUCKET: [paths]} — the changed-path routing every expert,
    the @fuze handler and A2A use instead of "which repository is this"."""
    out = {}
    for path in paths:
        p = project_for_path(manifest, path)
        out.setdefault(p["name"] if p else ROOT_BUCKET, []).append(_norm_path(path))
    return out


def affected(manifest, paths):
    """Projects with at least one changed path, in manifest order."""
    names = set(route(manifest, paths))
    return [p for p in projects(manifest) if p["name"] in names]


# --------------------------------------------------------------------------- derived views


def effective_manifest(manifest, project):
    """A v1-shaped manifest for ONE project, for gates written against the single layout.

    The project's identity/expert/expertMonitors/runner/class replace the root's, and
    `layout`/`projects`/`owners` are removed, so a gate reading it cannot tell it apart from
    a standalone product's manifest — which is exactly what lets the v1 gates run per
    project unchanged.
    """
    if not is_monorepo(manifest):
        return dict(manifest)
    eff = {k: v for k, v in manifest.items() if k not in ("layout", "projects", "owners")}
    raw = project["raw"]
    eff["identity"] = dict(project["identity"])
    eff["expert"] = project["expert"]
    eff["expertMonitors"] = list(project["expertMonitors"])
    eff["class"] = project["class"]
    if project.get("runner"):
        eff["ci"] = {**(manifest.get("ci") or {}), "runner": project["runner"]}
    for key in ("tier", "dependsOn", "providesTo", "portal"):
        if key in raw:
            eff[key] = raw[key]
    return eff


def codeowners(manifest):
    """The GENERATED CODEOWNERS for a monorepo: a root `*` line, then one path block per
    project. GitHub applies the LAST matching pattern, so the root line comes first and the
    project blocks override it for their own trees."""
    root_owners = list((manifest or {}).get("owners") or DEFAULT_OWNERS)
    lines = [
        "# GENERATED from .fuze/manifest.json (projects[].owners) by FuzeSDLC monorepo mode.",
        "# Edit the manifest, not this file: sdlc-bootstrap and governance-sync regenerate it.",
        "# Required by the \"Protect default branch\" ruleset (code-owner review).",
        "# GitHub applies the LAST matching pattern, so project blocks override the root line.",
        "",
        f"*       {' '.join(root_owners)}",
    ]
    for p in sorted(projects(manifest), key=lambda p: p["path"]):
        if p["path"] == ".":
            continue
        lines += ["", f"# {p['name']} — expert: {p['expert'] or '(none)'}"
                      f", namespace: {p['namespace'] or '(none)'}",
                  f"/{p['path']}/ {' '.join(p['owners'])}"]
    return "\n".join(lines) + "\n"


def matrix(manifest, paths=None):
    """GitHub Actions `strategy.matrix` JSON: {"include": [...]} with one row per (affected)
    project. An empty include is returned as such; callers guard on `!= '{"include":[]}'`
    rather than letting an empty matrix fail the job."""
    rows = affected(manifest, paths) if paths is not None else projects(manifest)
    return {"include": [{"name": p["name"], "path": p["path"], "namespace": p["namespace"],
                         "expert": p["expert"] or "", "runner": p["runner"] or "ubuntu-latest"}
                        for p in rows]}


# --------------------------------------------------------------------------- CLI


def _read_paths(src):
    if src == "-":
        text = sys.stdin.read()
    else:
        with open(src, encoding="utf-8") as f:
            text = f.read()
    return [ln.strip() for ln in text.splitlines() if ln.strip()]


def _substitute(arg, p, root):
    vals = {"path": p["path"], "name": p["name"], "namespace": p["namespace"],
            "expert": p["expert"] or "", "runner": p["runner"] or "", "root": root}
    for key, val in vals.items():
        arg = arg.replace("{" + key + "}", str(val))
    return arg


def run_per_project(manifest, root, cmd, paths=None, out=print):
    """Run `cmd` once per project; returns the worst exit code. ALL projects run even after
    a failure, so one product's red does not hide another's."""
    targets = affected(manifest, paths) if paths is not None else projects(manifest)
    if not targets:
        out("fuze-projects: no affected project — nothing to run")
        return 0
    worst = 0
    abs_root = os.path.abspath(root)
    for p in targets:
        argv = [_substitute(a, p, abs_root) for a in cmd]
        cwd = os.path.join(abs_root, p["path"]) if p["path"] != "." else abs_root
        out(f"::group::[{p['name']}] {' '.join(argv)}  (cwd={p['path']})")
        rc = subprocess.call(argv, cwd=cwd)
        out("::endgroup::")
        out(f"fuze-projects: [{p['name']}] exit {rc}")
        worst = max(worst, rc)
    return worst


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    cmd = []
    if "--" in argv:
        i = argv.index("--")
        argv, cmd = argv[:i], argv[i + 1:]
    if not argv:
        print(__doc__, file=sys.stderr)
        return 2
    sub, rest = argv[0], argv[1:]
    root, as_json, paths_from, use_all, positional = ".", False, None, False, []
    it = iter(rest)
    for a in it:
        if a == "--root":
            root = next(it, ".")
        elif a == "--json":
            as_json = True
        elif a == "--paths-from":
            paths_from = next(it, "-")
        elif a == "--all":
            use_all = True
        elif a.startswith("--"):
            print(f"fuze-projects: unknown flag {a}", file=sys.stderr)
            return 2
        else:
            positional.append(a)

    manifest = load_manifest(root)
    if not manifest and sub != "list":
        print(f"fuze-projects: no {MANIFEST_REL} under {root}", file=sys.stderr)
        return 1
    paths = None if (use_all or paths_from is None) else _read_paths(paths_from)

    if sub == "list":
        rows = [{k: v for k, v in p.items() if k != "raw"} for p in projects(manifest)]
        if as_json:
            print(json.dumps({"layout": layout(manifest), "projects": rows}, indent=2))
        else:
            print(f"layout: {layout(manifest)}")
            for p in rows:
                print(f"  {p['name']:<14} {p['path']:<24} ns={p['namespace'] or '-':<10} "
                      f"expert={p['expert'] or '-'} runner={p['runner'] or '-'}")
        return 0
    if sub == "validate":
        errs = validate(manifest)
        for e in errs:
            print(f"  ✗ {e}")
        print(f"fuze-projects: {'OK' if not errs else f'{len(errs)} violation(s)'} "
              f"(layout={layout(manifest)}, projects={len(projects(manifest))})")
        return 1 if errs else 0
    if sub == "owner-of":
        for path in positional:
            p = project_for_path(manifest, path)
            print(f"{path}\t{p['name'] if p else ROOT_BUCKET}\t{(p or {}).get('expert') or ''}")
        return 0
    if sub == "route":
        print(json.dumps(route(manifest, paths or []), indent=2, sort_keys=True))
        return 0
    if sub == "matrix":
        print(json.dumps(matrix(manifest, paths), separators=(",", ":")))
        return 0
    if sub == "codeowners":
        sys.stdout.write(codeowners(manifest))
        return 0
    if sub == "run":
        if not cmd:
            print("fuze-projects: run needs a command after --", file=sys.stderr)
            return 2
        errs = validate(manifest)
        if errs:
            for e in errs:
                print(f"  ✗ {e}", file=sys.stderr)
            print("fuze-projects: refusing to run per project on an invalid manifest — "
                  "a gate run against the wrong project set is a gate that checked nothing",
                  file=sys.stderr)
            return 1
        return 1 if run_per_project(manifest, root, cmd, paths) else 0
    print(f"fuze-projects: unknown subcommand {sub!r}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
