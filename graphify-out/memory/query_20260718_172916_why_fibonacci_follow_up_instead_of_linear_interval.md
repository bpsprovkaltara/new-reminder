---
type: "query"
date: "2026-07-18T17:29:16.840737+00:00"
question: "Why Fibonacci follow-up instead of linear intervals?"
contributor: "graphify"
source_nodes: ["Rationale: Fibonacci Follow-up", "Fibonacci Follow-up Sequence", "Reminder Lifecycle Data Flow", "BullMQ Job Queue", "WhatsApp Quick Reply", "enqueueFollowupReminder()"]
---

# Q: Why Fibonacci follow-up instead of linear intervals?

## Answer

Fibonacci (5,8,13,21…377 min) was chosen because linear/constant intervals either flood early or go silent late. Fib is aggressive early then backs off like exponential without growing too fast; cap ~6h keeps messages in working hours. Graph path: Rationale → Sequence → Reminder Lifecycle → (BullMQ for durable delay jobs, Quick Reply to cancel further follow-ups, Eligibility for who gets reminded). Code implements via FIBONACCI_INTERVALS + enqueueFollowupReminder, stopped by max_followups / followup_seq. Graph gap: no edge from doc rationale to enqueueFollowupReminder (community 3 vs 7) — semantic extraction didn't bridge that AST/code path.

## Source Nodes

- Rationale: Fibonacci Follow-up
- Fibonacci Follow-up Sequence
- Reminder Lifecycle Data Flow
- BullMQ Job Queue
- WhatsApp Quick Reply
- enqueueFollowupReminder()