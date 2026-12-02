#!/bin/zsh
# IMP-03/04/05 verification in a clean copy that is turned into a throwaway git repo
# (one commit), so it behaves like a fresh clone. Usage: verify-clean-clone.sh <repo> <empty-dir>
# Uses its own local DB (port 54339) and alternative service ports; never touches a
# developer's running copy.
set -u
REPO=$1; C=$2
rm -rf $C; mkdir -p $C
(cd $REPO && git ls-files -co --exclude-standard | grep -v '^docs/baseline/' | while IFS= read -r f; do [ -e "$f" ] && print -r -- "$f"; done | rsync -a --files-from=- . $C/)
cd $C
git init -q && git add -A && git -c user.name=verify -c user.email=verify@example.invalid commit -qm "clean-clone snapshot"
export LOCAL_DB_PORT=54339
echo "## V0 environment"; date -u +%FT%TZ; uname -sm; echo "node $(node -v), pnpm $(pnpm -v), $(gitleaks version 2>/dev/null | sed 's/^/gitleaks /'), $(actionlint -version | head -1 | sed 's/^/actionlint /')"; echo "files: $(git ls-files | wc -l | tr -d ' ')"

echo "## V1 workflow lint"; actionlint .github/workflows/*.yml && echo "actionlint: OK"

echo "## V2 full CI emulation (pnpm ci:local)"
pnpm ci:local > ci.log 2>&1; rc=$?
grep -E '^==>|All matched|Tests  |Test Files|passed \(|skipped|PASS  |no leaks|No known|ALL CI|FAIL|failed' ci.log | grep -vE '✓' | sed 's/^ *//'
echo "exit=$rc"

echo "## V3 negative tests"
# Deliberately fake AWS-style key, planted to prove the scanner catches it. gitleaks:allow
echo 'const k = "AKIAZ7QXR4MPLE5TESTQ"; const s = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYzEXAMPLEKEYQ";' > apps/api/src/planted-secret.ts # gitleaks:allow
sh scripts/scan-secrets.sh > neg1.log 2>&1; echo "planted AWS key -> secret scan exit=$? ($(grep -c 'RuleID\|Finding\|leaks found' neg1.log) finding lines)"; rm apps/api/src/planted-secret.ts
echo 'x="postgresql://billing_api:hunter2@db/x"' > apps/web/dist/assets/zz.js; pnpm -s check:bundle > neg2.log 2>&1; echo "planted DB URL -> bundle guard exit=$?"; rm apps/web/dist/assets/zz.js

echo "## V4 local DB + live services (dev mode, alt ports)"
pnpm -s db:up 2>&1 | grep -E 'Started|migrations|marked'
python3 -I - "$C" <<'PY'
import subprocess, os, signal, time, urllib.request, urllib.error, sys, json
C=sys.argv[1]
def get(u, headers=None):
    try:
        r=urllib.request.urlopen(urllib.request.Request(u, headers=headers or {}), timeout=4); return r.status, r.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()
    except Exception as e: return type(e).__name__, ''
def wait(urls):
    for _ in range(80):
        if all(get(u)[0] in (200,) for u in urls): return
        time.sleep(0.5)
base=dict(os.environ, API_PORT='3001', WORKER_HEALTH_PORT='3101', WEB_API_PROXY_TARGET='http://127.0.0.1:3001')
p=subprocess.Popen(['pnpm','dev'], cwd=C, env=base, stdout=open(C+'/dev.log','w'), stderr=subprocess.STDOUT, start_new_session=True)
wait(['http://127.0.0.1:3001/health/ready','http://127.0.0.1:3101/health/ready','http://127.0.0.1:5173/'])
s,b=get('http://127.0.0.1:3001/health/ready'); print('api ready', s, b[b.find('"checks"'):])
s,b=get('http://127.0.0.1:3101/health/ready'); print('worker ready', s, b[b.find('"checks"'):])
s,b=get('http://127.0.0.1:3001/api/v1/openapi.json'); print('GET /api/v1/openapi.json', s, json.loads(b).get('openapi') if s==200 else b[:80])
s,b=get('http://127.0.0.1:3001/api/v1/invoices'); print('GET /api/v1/invoices (no token)', s, b)
s,b=get('http://127.0.0.1:5173/api/v1/invoices'); print('via web proxy', s, json.loads(b)['error']['code'] if b.startswith('{') else b[:60])
r=subprocess.run(['node','scripts/smoke.js'], cwd=C, capture_output=True, text=True, env=dict(os.environ, SMOKE_API_URL='http://127.0.0.1:3001', SMOKE_WORKER_URL='http://127.0.0.1:3101', SMOKE_WEB_URL='http://127.0.0.1:5173'))
print('\n'.join(l for l in r.stdout.splitlines() if l.strip().startswith(('PASS','FAIL','WARN','All','checks'))), '\nsmoke exit', r.returncode)
os.killpg(p.pid, signal.SIGINT); p.wait(timeout=20); time.sleep(1)
print('## V5 environment separation, live: API with APP_ENV=test against the database marked "local"')
q=subprocess.Popen(['pnpm','--filter','@billing/api','dev'], cwd=C, env=dict(base, APP_ENV='test'), stdout=open(C+'/mismatch.log','w'), stderr=subprocess.STDOUT, start_new_session=True)
for _ in range(60):
    if get('http://127.0.0.1:3001/health/live')[0]==200: break
    time.sleep(0.5)
s,b=get('http://127.0.0.1:3001/health/ready'); print('api ready (mismatch)', s, b[b.find('"checks"'):])
os.killpg(q.pid, signal.SIGINT); q.wait(timeout=20)
PY
grep -h 'environment check failed' mismatch.log | head -1 | sed 's/^/  log: /' | cut -c1-200
echo "## V6 deploy migration refuses a mismatched target"
APP_ENV=staging NODE_ENV=production DIRECT_URL=$(grep '^DIRECT_URL=' .local/db.env | cut -d= -f2-) pnpm -s --filter @billing/database migrate:deploy 2>&1 | grep -E 'refusing|failed' | head -2
pnpm -s db:down >/dev/null 2>&1
echo "## V7 cleanup"; echo "leftover listeners: $(lsof -nP -iTCP:3001,3101,5173,5179,4199,54339 -sTCP:LISTEN | wc -l | tr -d ' ')"
