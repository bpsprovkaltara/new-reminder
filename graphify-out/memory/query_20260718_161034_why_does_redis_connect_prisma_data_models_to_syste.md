---
type: "query"
date: "2026-07-18T16:10:34.380175+00:00"
question: "Why does Redis connect Prisma Data Models to System Architecture Roles?"
contributor: "graphify"
source_nodes: ["BullMQ Job Queue", "Redis", "Prisma Singleton Client", "Scheduler Role", "Worker Role"]
---

# Q: Why does Redis connect Prisma Data Models to System Architecture Roles?

## Answer

Redis is the shared backing store for BullMQ, which implements the scheduler/worker deployment split (System Architecture Roles). The graph path is: BullMQ Job Queue --shares_data_with--> Redis --conceptually_related_to--> storage_internal Shared Network --conceptually_related_to--> PostgreSQL --implements--> Prisma ORM --implements--> Prisma Singleton Client. So Redis bridges the queue-driven role architecture to the Prisma/Postgres data layer because both live on the same infra fabric, while BullMQ specifically shares Redis as its job store.

## Source Nodes

- BullMQ Job Queue
- Redis
- Prisma Singleton Client
- Scheduler Role
- Worker Role