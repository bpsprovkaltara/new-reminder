# ADR 0008 — TanStack Start as the only web framework

**Date:** 2026-12-27
**Status:** Accepted

## Context

The dashboard already used TanStack Start, but only as a static SPA. The API was a separate Fastify application with its own routing, validation, hooks and test calls, so a contributor had to learn two web frameworks to follow one request.

Fastify is mature and maintained, and no defect forced a move. The reason is maintenance: one framework is easier to learn and to change.

## Decision

1. **TanStack Start serves every HTTP endpoint** of the `web` and `all` roles as a server route. Fastify and its plugins are removed.
2. **`Bun.serve` runs the server, without Nitro.** `apps/server` keeps role selection, startup, static files and shutdown. The `scheduler` and `worker` roles serve only the health, metrics and WhatsApp status endpoints and never load the Start bundle.
3. **The dashboard stays an SPA that calls the REST API.** Integrated applications need REST anyway; server functions would add a second surface to secure.
4. **The domain is a workspace package outside the Start bundle**, so routes and the process share one Prisma client, Redis connection, metrics registry and WhatsApp session.
5. **Every handler names one access rule**, and access is checked before the body is read. A test walks the route tree and fails when a handler has no rule, except the one that answers unknown methods with 404.
6. **Path, method, status and JSON stay the same for every normal request**, held by contract tests written while Fastify still served production. Requests that were refused before may get another status, and a few odd inputs are no longer accepted, such as a value wrapped in a list; the changelog lists them.

## Consequences

**Positive:**

- Pages and endpoints follow one set of conventions, and a URL tells where its code is.
- There is no database migration, so redeploying the previous image is a full rollback.

**Negative:**

- What Fastify and its plugins provided is now code in this repository: static files, rate limits, client IP resolution, the body limit and response field filtering. See [the HTTP layer](../architecture.md#http-layer).
- TanStack Start is younger than Fastify. Upgrades need the contract and E2E tests.
- The rate-limit key keeps its `fastify-rate-limit-` name, so the old and the new container share one budget during a rolling update or a rollback.
