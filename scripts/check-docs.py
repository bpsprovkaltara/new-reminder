#!/usr/bin/env python3
# Vendored from project-rules setup/repo_docs_lint.py.
# Regenerate: python3 setup/sync_repo_docs_lint.py

"""Per-repo DOCS-STANDARD gate: References, SKILL-ROUTING, relative links.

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

DOC_ROOT_FILES = ("README.md", "AGENTS.md", "DESIGN.md", "PRODUCT.md")
AGENTS_MD_MAX_BYTES = 8 * 1024
LINK = re.compile(r"\]\(([^)\s]+)")
FENCE = re.compile(r"^(```|~~~).*?^\1", re.M | re.S)


def _section(text: str, heading: str) -> str | None:
    match = re.search(rf"^## {heading}\s*$(.*?)(?=^## |\Z)", text, re.M | re.S)
    return match.group(1) if match else None


def _exists_exact(repo: Path, path: Path) -> bool:
    """exists() with case-sensitive names inside the repo (macOS folds case)."""
    resolved = Path(os.path.normpath(path))
    try:
        parts = resolved.relative_to(repo).parts
    except ValueError:
        return resolved.exists()
    current = repo
    for part in parts:
        if not current.is_dir() or part not in os.listdir(current):
            return False
        current = current / part
    return True


def repo_docs_check(repo: Path, home: Path) -> dict:
    """References map, SKILL-ROUTING vs .claude/skills, and relative links of one repo."""
    fail: list[str] = []
    warn: list[str] = []
    listed = subprocess.run(
        ["git", "-C", str(repo), "ls-files", "--", *DOC_ROOT_FILES, "docs"],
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
    tracked = [line for line in listed.stdout.splitlines() if line.endswith(".md")]
    agents_path = repo / "AGENTS.md"
    agents = agents_path.read_text(errors="replace") if agents_path.is_file() else ""

    if agents_path.is_file():
        size = agents_path.stat().st_size
        if size > AGENTS_MD_MAX_BYTES:
            warn.append(
                f"agents-size: AGENTS.md is {size} bytes "
                f"(limit {AGENTS_MD_MAX_BYTES}; diet or record a written reason)"
            )

    references = _section(agents, "References")
    if references is None:
        fail.append("references: AGENTS.md has no '## References'")
    else:
        refs = {
            ref.strip("<>").split("#")[0].removeprefix("./")
            for ref in [*LINK.findall(references), *re.findall(r"`([^`\s]+)`", references)]
        }
        wanted = set()
        for rel in tracked:
            parts = rel.split("/")
            if rel in ("DESIGN.md", "PRODUCT.md") or (len(parts) == 2 and parts[0] == "docs"):
                wanted.add(rel)
            elif len(parts) > 2 and parts[0] == "docs":
                wanted.add(f"docs/{parts[1]}/")
        fail += [
            f"references: missing {name}"
            for name in sorted(wanted)
            if not any(
                ref == name or (name.endswith("/") and ref.startswith(name.rstrip("/")))
                for ref in refs
            )
        ]

    block = re.search(r"SKILL-ROUTING:START(.*?)SKILL-ROUTING:END", agents, re.S)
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

    for rel in tracked:
        if rel.startswith("docs/adr/") or not (repo / rel).is_file():
            continue
        text = FENCE.sub("", (repo / rel).read_text(errors="replace"))
        for target in LINK.findall(text):
            target = target.strip("<>").split("#")[0].split("?")[0]
            if not target or re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I) or target.startswith("/"):
                continue
            resolved = ((repo / rel).parent / target).resolve()
            try:
                resolved.relative_to(repo.resolve())
            except ValueError:
                fail.append(
                    f"link: {rel} -> {target} (leaves repository; use https:// URL for other repos)"
                )
                continue
            if not _exists_exact(repo, (repo / rel).parent / target):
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
    parser.add_argument("--home", type=Path, default=Path.home(), help="home for global skill lookup")
    parser.add_argument("--json", action="store_true", help="emit JSON only")
    args = parser.parse_args(argv)
    repo = args.repo.resolve()
    if not (repo / ".git").exists():
        print(f"Docs: FAIL\n  FAIL not a git repository: {repo}", file=sys.stderr)
        return 1
    report = repo_docs_check(repo, args.home.resolve())
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        _print_report(report)
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())