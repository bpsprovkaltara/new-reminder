---
type: "query"
date: "2026-07-18T16:11:54.780500+00:00"
question: "Why was BullMQ chosen over in-process timers?"
contributor: "graphify"
source_nodes: ["Rationale: Why BullMQ", "BullMQ Job Queue", "reminder-outbound Queue", "Scheduler Role", "Worker Role", "No Important In-Memory State Rule", "Fibonacci Follow-up Sequence"]
---

# Q: Why was BullMQ chosen over in-process timers?

## Answer

BullMQ was chosen for durable at-least-once delivery in Redis: jobs survive restarts, support retry/backoff, per-job SLA TTL, and named queues. In-process setTimeout chains would lose pending sends on restart and cannot scale across workers. The graph ties Rationale: Why BullMQ → BullMQ Job Queue → reminder-outbound Queue → Scheduler/Worker roles, and via Redis to the No Important In-Memory State Rule. Fibonacci follow-ups are delayed jobs on the same queue; notifications reuse the same pattern. Role separation depends on this: scheduler enqueues, workers consume, web can enqueue ad-hoc — only possible because the queue is out-of-process.

## Source Nodes

- Rationale: Why BullMQ
- BullMQ Job Queue
- reminder-outbound Queue
- Scheduler Role
- Worker Role
- No Important In-Memory State Rule
- Fibonacci Follow-up Sequence