# ADR-0001: Runtime, toolchain and workspace pinning

- **Status:** Proposed. Awaiting engineering-lead review.
- **Date:** 2026-12-02
- **Task:** IMP-01
- **Traces:** TR-01 (version policy), TR-02, TR-13, NFR-09, IMP-007 §14 dependency checks / AT-22, AT-27

## Context

TRD-002 §02 version policy says: "Pin supported stable versions in the lockfile and
CI runtime image… No floating production dependencies." IMP-007 §04 asks IMP-01 to
"Pin supported Node LTS, package manager…" after a compatibility check. Prisma,
PostgreSQL and Chromium pins belong to IMP-02, IMP-05 and IMP-19.

## Decision

### Versions (verified 2026-12-02)

| Component            | Version           | Basis                                                                                                                                                                                         |
| -------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js              | 26.14.0 "Lithium" | Current **Active LTS** per nodejs.org `index.json`. The engineer's local Node 25.9.0 is a non-LTS release and is rejected.                                                                    |
| pnpm                 | 12.24.0           | Latest 12.x that passes the 3-day release-age gate. The lockfile records integrity hashes for every platform binary. 12.25.x was under 3 days old and failed our own gate on a fresh machine. |
| TypeScript           | 6.0.3             | `typescript-eslint` 8.74 supports `<6.1`. TypeScript 7 (native) is deferred until lint tooling supports it.                                                                                   |
| ESLint / ts-eslint   | 10.16.0 / 8.74.0  | `strictTypeChecked` configuration.                                                                                                                                                            |
| Vitest               | 5.1.2             | Unit test runner, as TRD-002 requires.                                                                                                                                                        |
| Express              | 5.3.0             | API, as TRD-002 requires.                                                                                                                                                                     |
| React / Vite         | 19.3.1 / 8.4.0    | Web, as TRD-002 requires. Vite 8.4.1 was under 3 days old.                                                                                                                                    |
| @vitejs/plugin-react | 6.3.0             | 6.3.1 was under 3 days old.                                                                                                                                                                   |
| tsx                  | 4.23.15           | Dev-time TS execution for API and worker. Production runs compiled `dist`.                                                                                                                    |

### Enforcement

1. `package.json` `engines` (`node >=26.14.0 <27`, `pnpm >=12.24.0 <13`) plus
   `engineStrict: true`. Install fails on another Node major. Verified with Node 25.9.0.
2. `packageManager: pnpm@12.24.0`. `.nvmrc` and `.node-version` hold `26.14.0`.
3. `saveExact: true`. All direct dependencies use exact versions. `pnpm-lock.yaml` is
   committed, and CI uses `--frozen-lockfile`.
4. **Supply chain:** `minimumReleaseAge: 4320` (3 days) and **no exemptions**. When
   pnpm offered to add `minimumReleaseAgeExclude` entries, we pinned older versions
   instead.
5. **Lifecycle scripts:** denied by default. `allowBuilds: { esbuild: false }` records
   an explicit review. esbuild's postinstall only re-validates its platform binary,
   which is already installed through an optional dependency. tsx and Vite are verified
   working without it.

### Workspace resolution

Packages export a custom condition, `@billing/source` → `src/*.ts`. tsx, Vite, Vitest
and `tsc --noEmit` enable it, so dev and test run against source without a prebuild.
Build configurations set `customConditions: []`, so production artifacts import the
compiled `dist`.

## Consequences

- Fresh dependency releases cannot be adopted for 3 days, including urgent upstream
  fixes. A security-driven exception requires a recorded engineering-lead decision.
- Upgrading Node, pnpm or TypeScript is a reviewed change to this ADR. The CI image
  (IMP-05) must match `.nvmrc`.
- Contributors need Node 26. The Node 25 that ships with some package managers is
  rejected, with a clear error.

## Open items

- Re-confirm all versions in IMP-05 when the CI runtime image is built.
- Decide whether to adopt TypeScript 7 once `typescript-eslint` supports it.
