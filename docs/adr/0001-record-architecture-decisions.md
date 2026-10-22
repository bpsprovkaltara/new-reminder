# ADR 0001 — Record architecture decisions

**Date:** 2026-05-02
**Status:** Accepted

## Context

As new-reminder grows in complexity — multiple deployment roles, a REST API layer, BullMQ queuing, and an SPA dashboard — significant technical decisions are being made that affect the entire system. These include choices about infrastructure, libraries, data models, and cross-cutting patterns.

Without a record of *why* a decision was made, future contributors must reverse-engineer intent from code, often leading to incorrect assumptions, unintended reversals, or duplicated debate. Onboarding new contributors is harder when the reasoning behind key design choices is undocumented.

The project needed a lightweight, low-friction way to capture these decisions close to the code, in a format that is version-controlled and reviewable alongside source changes.

## Decision

We will use Architecture Decision Records (ADRs) to document significant technical decisions affecting the new-reminder codebase.

Each ADR is a short Markdown file stored in `docs/decisions/` and named `NNNN-short-title.md` (zero-padded four-digit sequence number). Each ADR contains:

- **Title** — a noun phrase describing the decision
- **Date** — the date the decision was recorded (YYYY-MM-DD)
- **Status** — one of: `Proposed`, `Accepted`, `Deprecated`, `Superseded by ADR NNNN`
- **Context** — the situation, forces, and constraints that prompted the decision
- **Decision** — what was decided, stated clearly
- **Consequences** — the resulting trade-offs, positive and negative

An ADR is created when:

- A new library or infrastructure component is adopted
- A significant architectural pattern is established or changed
- A deliberate trade-off is made that is not obvious from the code alone
- A previous decision is reversed or superseded

ADRs are not required for routine feature additions that follow established patterns, bug fixes, or documentation-only changes.

ADRs are immutable once accepted. If a decision changes, a new ADR is written with status `Superseded by ADR NNNN`, and the original ADR is updated to reference the superseding one. Old ADRs are never deleted.

## Consequences

**Positive:**

- Future contributors can understand *why* the system is built the way it is, not just *how*.
- Design debates are resolved once and recorded, reducing repeated discussion across contributors and time.
- Onboarding time is reduced — new contributors can read the ADR index to understand key decisions quickly.
- ADRs are reviewed in pull requests alongside code, keeping documentation current with the codebase.

**Negative:**

- A small amount of overhead is added to significant decisions — contributors must write an ADR before or alongside the change.
- The value of ADRs depends on consistent adoption; if the practice is not maintained, the record becomes incomplete and potentially misleading.
- Decisions captured in early ADRs may become outdated as the system evolves — this is expected and handled through the superseding mechanism, not by editing old records.
