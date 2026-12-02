# IMP-01: Implementation plan

| Field              | Value                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------- |
| Task               | IMP-01. Sprint 1 (E01 Foundation & delivery skeleton), 3 days estimated                                         |
| Work (IMP-007 §06) | "Bootstrap pnpm workspace, lock runtime/tool versions; web/API/worker health checks and shared lint/typecheck." |
| Depends on         | none                                                                                                            |
| Acceptance         | "Clean clone installs, builds and starts using documented commands. TR-01/02/13; AT-27."                        |
| Related            | IMP-007 §04 bootstrap checklist; TRD-002 §02–03, §11; SRS NFR-09/10; AGENTS baseline §17                        |
| Unblocks           | IMP-02, IMP-03, IMP-04 and IMP-05 (all depend on IMP-01)                                                        |

## Repository state before the task

- One commit (`581be6b`) containing the baseline PDFs and empty `docs/*` folders.
- `AGENTS.md`, `TASKS.md` and `README.md` existed but were **empty** (0 bytes).
- `PROJECT_STATUS.md`, `CHANGELOG.md` and the traceability matrix did not exist.
- No application code existed, so there was no working functionality to preserve.

## Scope

**In scope**

1. pnpm workspace with `apps/{web,api,worker}` and `packages/shared` (TR-02).
2. Exact runtime and tool pins, enforced at install, plus a committed lockfile and
   supply-chain gates (TR-01/13 version policy, NFR-09).
3. Health probes: API and worker `/health/live` and `/health/ready`; a static web
   `/health.json`; and a web status page that calls the API.
4. A structured JSON logger and request IDs as the observability foundation (NFR-10,
   TR-13 "structured logs with request/job IDs").
5. Shared lint (ESLint strict type-checked), Prettier, strict TypeScript typecheck
   and Vitest unit tests, wired into `pnpm check`.
6. Documented commands (README) and a `.env.example` that separates browser-public
   config from server-only config.

**Out of scope (owned by later tasks)**

| Item                                                    | Owner           |
| ------------------------------------------------------- | --------------- |
| Database, Prisma, migrations, DB readiness check        | IMP-02          |
| Zod DTOs, OpenAPI, final error envelope, contract tests | IMP-03          |
| UX tokens, Tailwind/shadcn, route shell                 | IMP-04          |
| CI, secret scanning, environments, CI runtime image     | IMP-05          |
| Job processing                                          | IMP-11 / IMP-18 |

## Design decisions

- **Modular monolith (TR-01):** one Express API and a separate worker process share
  `packages/shared`. The browser talks only to the API.
- **Source resolution:** a custom export condition, `@billing/source`, lets dev and
  test run on TypeScript source while production runs compiled `dist`. See ADR-0001.
- **Health semantics:** liveness never touches dependencies. Readiness aggregates
  checks (worst status wins) and returns 503 only when `unavailable`. Probe responses
  carry no error details.
- **Security defaults:** bind to localhost outside production. Disable
  `x-powered-by` and ETags. Send `no-store` on probes. Echo a request ID only if it is
  a UUID. Never log query strings. The fallback error handler is generic. Production
  source maps are `hidden`.
- **Shared package is platform-neutral:** no Node or DOM types, so the browser can
  import it.

## Verification plan

| #   | Check                                            | Evidence                                       |
| --- | ------------------------------------------------ | ---------------------------------------------- |
| V1  | `pnpm install --frozen-lockfile` in a clean copy | exit 0                                         |
| V2  | Engine enforcement with Node 25                  | `ERR_PNPM_UNSUPPORTED_ENGINE`                  |
| V3  | `pnpm check`                                     | exit 0                                         |
| V4  | `pnpm build`                                     | exit 0 and `dist/` present for every workspace |
| V5  | `pnpm start`: probe each service, then stop      | all probes 200 and clean shutdown              |
| V6  | `pnpm dev`: probe each service, then stop        | all probes 200                                 |
| V7  | Supply-chain gates hold with no exemptions       | install passes without exclusions              |

## Risks

- The local machine has Node 25 (non-LTS). Mitigation: verify with a checksum-verified
  Node 26.14.0 and document the prerequisite.
- New releases are blocked by the release-age gate. Mitigation: pin older compliant
  versions; never bypass the gate.
