#!/usr/bin/env python3
# Vendored from project-rules setup/repo_docs_lint.py.
# Regenerate: python3 setup/sync_repo_docs_lint.py

"""Per-repo DOCS-STANDARD gate for entry points, references and relative links.

Used by ``setup/doctor.py --docs --repo-path`` and vendored as ``scripts/check-docs.py``
in application repositories (CI). Regenerate vendored copies with
``python3 setup/sync_repo_docs_lint.py``.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote

DOC_ROOT_FILES = ("README.md", "AGENTS.md", "DESIGN.md", "PRODUCT.md")
AGENTS_MD_MAX_BYTES = 8 * 1024
REGULAR_FILE_MODES = ("100644", "100755")
README_HEADINGS = ("Features", "Technology", "Quick start", "Documentation")
AGENTS_HEADINGS = (
    "Project overview", "Commands", "Architecture", "Invariants and security",
    "Working agreements", "Verification", "References",
)
LEGACY_AGENTS_HEADINGS = (
    "Project identity", "Stack", "Commands", "Source of truth", "Structure / Layers",
    "Invariants and flows", "Security", "How to work", "Verification",
    "Definition of Done", "References",
)
WORKSPACE_BRIDGE = (
    "Follow the workspace rules in `../../WORKFLOW.md` when available. "
    "For linked worktrees, resolve the workspace from the main checkout using "
    "`git rev-parse --path-format=absolute --git-common-dir`. "
    "A standalone clone needs only this repository."
)
LINK = re.compile(r"\]\((<[^>\n]+>|[^)\s]+)")
LINK_DEFINITION = re.compile(r"^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]+(<[^>\n]+>|\S+)", re.M)
LINK_DEFINITION_NAMED = re.compile(r"^ {0,3}\[(?!\^)([^\]\n]+)\]:[ \t]+(<[^>\n]+>|\S+)", re.M)
LINK_DEFINITION_LINE = re.compile(r"^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]+.*$", re.M)
REF_FULL_OR_COLLAPSED = re.compile(r"\[([^\]\n]+)\]\[([^\]\n]*)\]")
REF_SHORTCUT = re.compile(r"(?<!\])\[([^\]\n]+)\](?![(\[:])")
FENCE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})(.*)$")
H2 = re.compile(r"^[ ]{0,3}##[ \t]+(.+?)[ \t]*$", re.M)
COMMENT = re.compile(r"<!--.*?-->", re.S)


def _without_fences(text: str) -> str:
    lines = []
    opening = ""
    for line in text.splitlines():
        candidate = re.sub(r"^(?:[ ]{0,3}>[ \t]?)+", "", line)
        if not opening:
            candidate = re.sub(r"^[ ]{0,3}(?:[-+*]|\d+[.)])[ \t]+", "", candidate)
        match = FENCE.match(candidate)
        if opening:
            if match and match[1].startswith(opening) and not match[2].strip():
                opening = ""
        elif match and (match[1][0] == "~" or "`" not in match[2]):
            opening = match[1]
            lines.append("")
        else:
            lines.append(line)
    return "\n".join(lines)


def _sections(text: str) -> tuple[list[str], dict[str, str]]:
    matches = list(H2.finditer(text))
    headings = []
    sections = {}
    for index, match in enumerate(matches):
        heading = re.sub(r"[ \t]+#+$", "", match[1]).strip()
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        headings.append(heading)
        sections.setdefault(heading, text[match.end():end])
    return headings, sections


def _heading_issues(file: str, actual: list[str], expected: tuple[str, ...]) -> list[str]:
    missing = [f"headings: {file} has no '## {name}'" for name in expected if name not in actual]
    duplicate = [
        f"headings: {file} repeats '## {name}'" for name in expected if actual.count(name) > 1
    ]
    if missing or duplicate:
        return missing + duplicate
    if [name for name in actual if name in expected] != list(expected):
        return [f"headings: {file} must order the required headings as {', '.join(expected)}"]
    return []


def _has_bridge(section: str) -> bool:
    prose = re.sub(r"(?m)^ {0,3}>[ \t]?", "", section)
    prose = re.sub(r"(?m)^(?: {4}|\t).*$", "", prose)
    return any(WORKSPACE_BRIDGE == " ".join(text.split()) for text in re.split(r"\n[ \t]*\n", prose))


def _target(link: str) -> str:
    return link.strip("<>").split("#", 1)[0].split("?", 1)[0]


def _normalize_label(label: str) -> str:
    return " ".join(label.split()).casefold()


def _link_definitions(text: str) -> dict[str, str]:
    definitions: dict[str, str] = {}
    for label, target in LINK_DEFINITION_NAMED.findall(text):
        definitions.setdefault(_normalize_label(label), target)
    return definitions


def _references(section: str, repo: Path, definitions: dict[str, str] | None = None) -> set[str]:
    links = LINK.findall(section) + re.findall(r"`([^`\s]+)`", section)
    if definitions:
        plain = LINK_DEFINITION_LINE.sub("", re.sub(r"`[^`\n]+`", "", section))
        labels = [
            _normalize_label(label or text)
            for text, label in REF_FULL_OR_COLLAPSED.findall(plain)
        ]
        labels.extend(_normalize_label(label) for label in REF_SHORTCUT.findall(plain))
        for label in labels:
            if label in definitions:
                links.append(definitions[label])
    paths = {unquote(_target(link)).removeprefix("./") for link in links}
    return {
        path for path in paths
        if (path in DOC_ROOT_FILES or path.startswith("docs/"))
        and ".." not in Path(path).parts and _exists_exact(repo, repo / path)
    }


def _git_common_dir(repo: Path) -> Path | None:
    result = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "--path-format=absolute", "--git-common-dir"],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode == 0 and result.stdout.strip():
        return Path(result.stdout.strip()).resolve()
    fallback = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "--git-common-dir"],
        capture_output=True,
        text=True,
        check=False,
    )
    if fallback.returncode != 0 or not fallback.stdout.strip():
        return None
    raw = Path(fallback.stdout.strip())
    return (raw if raw.is_absolute() else (repo / raw)).resolve()


def _active_status(repo: Path, *, active: bool) -> tuple[bool, str | None]:
    if active or repo.parent.name == "01-active":
        return True, None
    if not (repo / ".git").is_file():
        return False, None
    common = _git_common_dir(repo)
    if common is None:
        return False, "active-tier: cannot resolve git common dir; pass --active for known active projects"
    if common.name == ".git":
        return common.parent.parent.name == "01-active", None

    # Separate Git metadata or bare repo: a metadata directory alone cannot prove tier ownership.
    checkouts: list[Path] = []
    wt = subprocess.run(
        ["git", "-C", str(repo), "worktree", "list", "--porcelain"],
        capture_output=True,
        text=True,
        check=False,
    )
    if wt.returncode == 0:
        for block in wt.stdout.strip().split("\n\n"):
            lines = block.splitlines()
            if any(line.strip() == "bare" for line in lines):
                continue
            for line in lines:
                if line.startswith("worktree "):
                    path = Path(line.split(" ", 1)[1].strip()).resolve()
                    if path != common:
                        checkouts.append(path)
    core_wt = subprocess.run(
        ["git", "-C", str(repo), "config", "--get", "core.worktree"],
        capture_output=True,
        text=True,
        check=False,
    )
    if core_wt.returncode == 0 and core_wt.stdout.strip():
        raw_wt = Path(core_wt.stdout.strip())
        resolved_wt = (raw_wt if raw_wt.is_absolute() else (common / raw_wt)).resolve()
        if resolved_wt != common:
            checkouts.append(resolved_wt)

    if any(checkout.parent.name == "01-active" for checkout in checkouts):
        return True, None
    return False, (
        "active-tier: separate Git metadata cannot prove tier ownership; "
        "pass --active for known active projects"
    )


def _exists_exact_entry(repo: Path, path: Path) -> bool:
    """Case-sensitive directory entry check inside repo, including symlinks."""
    normalized = Path(os.path.normpath(path))
    try:
        parts = normalized.relative_to(repo).parts
    except ValueError:
        return os.path.lexists(normalized)
    current = repo
    for part in parts:
        if not current.is_dir() or part not in os.listdir(current):
            return False
        current = current / part
    return os.path.lexists(current)


def _exists_exact(repo: Path, path: Path) -> bool:
    """exists() with case-sensitive names inside the repo (macOS folds case)."""
    return _exists_exact_entry(repo, path) and Path(os.path.normpath(path)).exists()


def _is_gitignored(repo: Path, rel: str) -> bool:
    ignored = subprocess.run(
        [
            "git", "-C", str(repo), "-c", "core.excludesFile=/dev/null",
            "check-ignore", "-q", "--no-index", "--", rel,
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return ignored.returncode == 0


def repo_docs_check(repo: Path, home: Path, *, active: bool = False) -> dict:
    """Check an application checkout. Pass active=True to enforce the active tier anywhere."""
    repo = repo.resolve()
    fail: list[str] = []
    warn: list[str] = []
    if not (repo / ".git").exists():
        return {"status": "FAIL", "fail": [f"not a git checkout: {repo}"], "warn": warn}
    listed = subprocess.run(
        ["git", "-C", str(repo), "ls-files", "--stage", "-z", "--", *DOC_ROOT_FILES, "CLAUDE.md", "docs"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        check=False,
    )
    if listed.returncode != 0:
        return {
            "status": "FAIL",
            "fail": [f"git ls-files failed (exit {listed.returncode}); not a git checkout?"],
            "warn": warn,
        }
    index = {}
    for entry in listed.stdout.split("\0"):
        if entry:
            metadata, rel = entry.split("\t", 1)
            index[rel] = metadata.split()[0]
    if index.get("CLAUDE.md") != "120000":
        fail.append("symlink: Git must track CLAUDE.md as 120000")
    tracked = {
        rel for rel, mode in index.items()
        if rel.endswith(".md") and rel != "CLAUDE.md" and mode in REGULAR_FILE_MODES
    }
    required = ["README.md", "AGENTS.md"]
    is_active, active_warning = _active_status(repo, active=active)
    if active_warning:
        warn.append(active_warning)
    if is_active:
        required.append("docs/testing.md")
    for rel in required:
        path = repo / rel
        if not _exists_exact_entry(repo, path):
            fail.append(f"required: missing {rel}")
        elif path.is_symlink() or not path.is_file():
            fail.append(f"required: {rel} must be a regular file")
        else:
            mode = index.get(rel)
            if mode in REGULAR_FILE_MODES:
                pass
            elif mode is not None:
                fail.append(f"required: Git must track {rel} as a regular file (found {mode})")
            elif _is_gitignored(repo, rel):
                fail.append(f"required: {rel} is gitignored")
            else:
                fail.append(f"required: {rel} is untracked")

    claude = repo / "CLAUDE.md"
    if (
        not _exists_exact_entry(repo, claude)
        or not claude.is_symlink()
        or Path(os.readlink(claude)) != Path("AGENTS.md")
        or not claude.is_file()
    ):
        fail.append("symlink: CLAUDE.md must point to AGENTS.md")

    markdown = {}
    agents = ""
    for rel in sorted(tracked | set(required)):
        path = repo / rel
        if (
            rel.startswith("docs/adr/")
            or not _exists_exact_entry(repo, path)
            or path.is_symlink()
            or not path.is_file()
        ):
            continue
        text = _without_fences(path.read_text(encoding="utf-8", errors="replace"))
        if rel == "AGENTS.md":
            agents = text
        markdown[rel] = COMMENT.sub("", text)

    if "AGENTS.md" in markdown:
        size = (repo / "AGENTS.md").stat().st_size
        if size > AGENTS_MD_MAX_BYTES:
            warn.append(
                f"agents-size: AGENTS.md is {size} bytes "
                f"(limit {AGENTS_MD_MAX_BYTES}; diet or record a written reason)"
            )

    readme_headings, readme_sections = _sections(markdown.get("README.md", ""))
    readme_defs = _link_definitions(markdown.get("README.md", ""))
    if "README.md" in markdown:
        fail.extend(_heading_issues("README.md", readme_headings, README_HEADINGS))

    if "AGENTS.md" in markdown:
        headings, sections = _sections(markdown["AGENTS.md"])
        agents_defs = _link_definitions(markdown["AGENTS.md"])
        short = _heading_issues("AGENTS.md", headings, AGENTS_HEADINGS)
        legacy = _heading_issues("AGENTS.md", headings, LEGACY_AGENTS_HEADINGS)
        is_legacy = (not legacy) or (
            bool(short) and ("Project identity" in headings or "How to work" in headings)
        )
        if short and legacy:
            fail.extend(legacy if is_legacy else short)
        working = "How to work" if is_legacy else "Working agreements"
        if not _has_bridge(sections.get(working, "")):
            fail.append(f"bridge: AGENTS.md needs the conditional workspace bridge in '## {working}'")

        if "References" in sections:
            refs = _references(sections["References"], repo, agents_defs)
            if not refs:
                fail.append("references: AGENTS.md must link README.md or local documentation")
            if "README.md" in refs:
                refs.update(_references(readme_sections.get("Documentation", ""), repo, readme_defs))
            wanted = set()
            for rel in tracked:
                parts = rel.split("/")
                if rel in ("DESIGN.md", "PRODUCT.md") or (len(parts) == 2 and parts[0] == "docs"):
                    wanted.add(rel)
                elif len(parts) > 2 and parts[0] == "docs":
                    wanted.add(f"docs/{parts[1]}/")
            for name in sorted(wanted):
                covered = any(
                    ref == name
                    or (name.endswith("/") and (ref == name.rstrip("/") or ref.startswith(name)))
                    for ref in refs
                )
                if not covered:
                    fail.append(f"references: missing {name}")

    block = re.search(
        r"^<!-- SKILL-ROUTING:START -->[ \t]*$(.*?)^<!-- SKILL-ROUTING:END -->[ \t]*$",
        agents, re.M | re.S,
    )
    routed = (
        set(re.findall(r"^\|\s*`?([a-z0-9][a-z0-9-]*)`?\s*\|", block.group(1), re.M))
        if block
        else set()
    )
    skills_dir = repo / ".claude/skills"
    local = (
        {p.name for p in skills_dir.iterdir() if (p / "SKILL.md").is_file()}
        if skills_dir.is_dir()
        else set()
    )
    fail += [f"skill-routing: {name} not in block" for name in sorted(local - routed)]
    warn += [
        f"skill-routing: {name} not installed"
        for name in sorted(routed - local)
        if not (home / ".claude/skills" / name).exists()
    ]

    for rel, text in markdown.items():
        for target in LINK.findall(text) + LINK_DEFINITION.findall(text):
            target = _target(target)
            if not target or re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I) or target.startswith("/"):
                continue
            target = unquote(target)
            path = (repo / rel).parent / target
            try:
                resolved = path.resolve()
            except (OSError, RuntimeError, ValueError):
                fail.append(f"link: {rel} -> {target}")
                continue
            try:
                resolved.relative_to(repo)
            except ValueError:
                fail.append(
                    f"link: {rel} -> {target} (leaves repository; use https:// URL for other repos)"
                )
                continue
            if not _exists_exact(repo, path):
                fail.append(f"link: {rel} -> {target}")
    return {"status": "FAIL" if fail else "PASS", "fail": fail, "warn": warn}


def _print_report(report: dict) -> None:
    print(f"Docs: {report['status']}")
    for issue in report.get("fail", []):
        print(f"  FAIL {issue}")
    for issue in report.get("warn", []):
        print(f"  warn {issue}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "repo",
        nargs="?",
        default=".",
        type=Path,
        help="path to repository root (default: current directory)",
    )
    parser.add_argument("--active", action="store_true", help="require docs/testing.md outside 01-active")
    parser.add_argument("--home", type=Path, default=Path.home(), help="home for global skill lookup")
    parser.add_argument("--json", action="store_true", help="emit JSON only")
    args = parser.parse_args(argv)
    repo = args.repo.resolve()
    if not (repo / ".git").exists():
        print(f"Docs: FAIL\n  FAIL not a git repository: {repo}", file=sys.stderr)
        return 1
    report = repo_docs_check(repo, args.home.resolve(), active=args.active)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        _print_report(report)
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
