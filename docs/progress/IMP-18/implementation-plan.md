# IMP-18: Implementation plan

| Field      | Value                                                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-18. Sprint 4 (E04), 3 days estimated                                                                                                  |
| Work       | "Worker leasing, heartbeat, expiry, bounded retry, job status/review; conditional IRP adapter and reconciliation interface (mock first)." |
| Depends on | IMP-11, IMP-16, IMP-17                                                                                                                    |
| Acceptance | "Crash replay one logical effect; IRP timeout reconciles same number; no delivery while pending. SR-05.3/X02; AT-07/23."                  |

## Scope

- **Worker job processor:** reclaim expired leases, claim with SKIP LOCKED, heartbeat,
  complete/fail with token fencing, bounded retry, review routing.
- **IRP adapter interface** plus an in-memory mock (deterministic IRN, scripted faults).
  `irp.register` looks up first, registers with the same number, then finalizes
  atomically (evidence, number ISSUED, invoice ISSUED, first PDF queued).
- **Job review API:** list jobs, view one, requeue a job held for REVIEW (audited).
