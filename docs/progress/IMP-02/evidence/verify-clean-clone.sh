#!/bin/zsh
# IMP-02 verification in a clean copy. Usage: verify-clean-clone.sh <repo> <empty-workdir>
# Requires Node 26.14.0 on PATH and PostgreSQL 17 binaries (auto-detected or PG_BIN).
# Uses its own local database (.local inside the copy, port 54339) and alternative
# service ports (API 3001, worker 3101, web dev 5173) so it never touches a running copy.
set -u
REPO=$1; C=$2
rm -rf $C; mkdir -p $C
(cd $REPO && git ls-files -co --exclude-standard | grep -v '^docs/baseline/' | while IFS= read -r f; do [ -e "$f" ] && print -r -- "$f"; done | rsync -a --files-from=- . $C/)
cd $C
export LOCAL_DB_PORT=54339
echo "## V0 environment"; date -u +%FT%TZ; uname -sm; echo "node $(node -v), pnpm $(pnpm -v)"; echo "files: $(find . -type f | wc -l | tr -d ' ')"
echo "## V1 install"; pnpm install --frozen-lockfile 2>&1 | grep -E 'supply-chain|built|Done|ERR'; echo "exit=${pipestatus[1]}"
echo "## V2 check (lint, format, typecheck, unit)"; pnpm check > check.log 2>&1; rc=$?; grep -E 'All matched|Tests  ' check.log; echo "exit=$rc"
echo "## V3 build"; pnpm build > build.log 2>&1; rc=$?; grep -E 'build: Done' build.log; echo "exit=$rc"
echo "## V4 integration (isolated PostgreSQL 17)"; pnpm test:integration > int.log 2>&1; rc=$?; grep -E '✓|×|Test Files|Tests ' int.log | sed 's/^ *//' ; echo "exit=$rc"
echo "## V5 local database: up, status, migrate, seed, reset"
pnpm -s db:up 2>&1 | grep -vE '^\$'; pnpm -s db:up 2>&1 | grep -E 'already|up to date'
pnpm -s db:status 2>&1 | grep -vE '^\$'
pnpm -s db:migrate:dev 2>&1 | grep -vE '^\$'; pnpm -s db:seed:test 2>&1 | grep -vE '^\$'
pnpm -s db:reset:local 2>&1 | grep -vE '^\$'
echo ".local permissions:"; ls -la .local | awk 'NR>1{print "  "$1, $NF}'
echo "git ignores .local: $(git -C $REPO check-ignore -q .local/db.env && echo yes || echo NO)"
echo "## V6 services + smoke (dev mode, alt ports)"
python3 -I - "$C" <<'PY'
import subprocess, os, signal, time, urllib.request, urllib.error, sys
C=sys.argv[1]
env=dict(os.environ, API_PORT='3001', WORKER_HEALTH_PORT='3101', WEB_API_PROXY_TARGET='http://127.0.0.1:3001')
def get(u):
    try: r=urllib.request.urlopen(u, timeout=4); return r.status, r.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()
    except Exception as e: return type(e).__name__, ''
def wait(urls):
    for _ in range(80):
        if all(get(u)[0]==200 for u in urls): return
        time.sleep(0.5)
p=subprocess.Popen(['pnpm','dev'], cwd=C, env=env, stdout=open(C+'/dev.log','w'), stderr=subprocess.STDOUT, start_new_session=True)
wait(['http://127.0.0.1:3001/health/ready','http://127.0.0.1:3101/health/ready','http://127.0.0.1:5173/'])
r=subprocess.run(['node','scripts/smoke.js'], cwd=C, capture_output=True, text=True, env=dict(os.environ, SMOKE_API_URL='http://127.0.0.1:3001', SMOKE_WORKER_URL='http://127.0.0.1:3101', SMOKE_WEB_URL='http://127.0.0.1:5173'))
print('\n'.join(l for l in r.stdout.splitlines() if l.strip().startswith(('PASS','FAIL','WARN','All','checks'))), '\nsmoke exit', r.returncode)
print('## V7 database outage and recovery')
subprocess.run(['pnpm','-s','db:down'], cwd=C, capture_output=True)
s,b=get('http://127.0.0.1:3001/health/ready'); print('db down: api', s, b[b.find('"checks"'):])
s,b=get('http://127.0.0.1:3101/health/ready'); print('db down: worker', s, b[b.find('"checks"'):])
subprocess.run(['pnpm','-s','db:up'], cwd=C, capture_output=True); time.sleep(1)
s,b=get('http://127.0.0.1:3001/health/ready'); print('db back: api', s, b[b.find('"checks"'):])
os.killpg(p.pid, signal.SIGINT); p.wait(timeout=20); time.sleep(1)
print('## V8 built output (node dist) with database')
procs=[subprocess.Popen(['pnpm','--filter',f,'start'], cwd=C, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True) for f in ('@billing/api','@billing/worker')]
wait(['http://127.0.0.1:3001/health/ready','http://127.0.0.1:3101/health/ready'])
for u in ('http://127.0.0.1:3001/health/ready','http://127.0.0.1:3101/health/ready'):
    s,b=get(u); print(s, u, b[b.find('"checks"'):])
for q in procs: os.killpg(q.pid, signal.SIGINT); q.wait(timeout=20)
PY
grep -h 'readiness check failed' dev.log | head -2 | sed 's/^/  log: /' | cut -c1-160
echo "## V9 secrets not printed"; echo "db passwords in logs: $(cat check.log build.log int.log dev.log | grep -c -F -f <(python3 -c "import json;d=json.load(open('.local/db-credentials.json'));print(d['superuser']);[print(v) for v in d['roles'].values()]") || true)"
pnpm -s db:down >/dev/null 2>&1; echo "leftover listeners: $(lsof -nP -iTCP:3001,3101,5173,54339 -sTCP:LISTEN | wc -l | tr -d ' ')"
