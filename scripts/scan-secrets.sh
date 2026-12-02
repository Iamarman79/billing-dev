#!/bin/sh
# Secret scan of every file git would commit (tracked + untracked-not-ignored), so local
# git-ignored files such as .local/ credentials are excluded, as in CI. Requires gitleaks
# (macOS: brew install gitleaks). IMP-05.
set -eu
command -v gitleaks >/dev/null 2>&1 || { echo "gitleaks not found (brew install gitleaks)"; exit 2; }
ROOT=$(git rev-parse --show-toplevel)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
cd "$ROOT"
# Only files that exist (a tracked file deleted in the working tree is skipped).
git ls-files -co --exclude-standard | while IFS= read -r f; do [ -e "$f" ] && printf '%s\n' "$f"; done \
  | rsync -a --files-from=- . "$WORK/"
cp .gitleaks.toml "$WORK/" 2>/dev/null || true
echo "Scanning $(git ls-files -co --exclude-standard | wc -l | tr -d ' ') files for secrets…"
gitleaks dir "$WORK" --config .gitleaks.toml --no-banner --redact --exit-code 1
if git rev-parse --verify HEAD >/dev/null 2>&1; then
  echo "Scanning git history…"
  gitleaks git . --config .gitleaks.toml --no-banner --redact --exit-code 1
fi
echo "PASS  no secrets found"
