#!/bin/sh
# Runs the same checks as .github/workflows/ci.yml, locally and in the same order
# (IMP-05). Use before opening a PR, or while no GitHub repository exists yet.
# Requires: Node 26.14.0, pnpm, PostgreSQL 17 binaries, Playwright Chromium, gitleaks.
set -eu
step() { printf '\n==> %s\n' "$1"; }
step "quality: install (frozen lockfile)";   pnpm install --frozen-lockfile
step "quality: lint, format, typecheck, unit + contract tests"; pnpm check
step "quality: production build";            pnpm build
step "quality: public bundle guard";         pnpm check:bundle
step "integration: PostgreSQL 17";           pnpm test:integration
step "e2e: browser tests (dev build)";       pnpm test:e2e
step "e2e: browser tests (v1 scope)";      pnpm test:e2e:v1
step "e2e: production build + security headers"; pnpm test:e2e:prod
step "secrets: gitleaks";                    pnpm scan:secrets
step "dependencies: audit";                  pnpm audit --prod --audit-level high
printf '\nALL CI CHECKS PASSED\n'
