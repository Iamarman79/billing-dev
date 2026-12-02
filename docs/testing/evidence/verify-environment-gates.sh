#!/bin/zsh
# Sprint 1 environment-resolution quality gates.
# Usage: verify-environment-gates.sh <repo> | sed "s|<repo-abs-path>|<repo>|g"
# Runs in the working repository with the Node/pnpm first on PATH.
set -u
R=$1; cd $R
L=$(mktemp -d)
echo "## E0 environment"; date -u +%FT%TZ; uname -sm; sw_vers -productVersion
echo "node: $(command -v node) $(node -v) arch=$(node -p process.arch) lts=$(node -p process.release.lts)"
echo "pnpm: $(command -v pnpm) $(pnpm -v)"
echo ".nvmrc=$(cat .nvmrc) .node-version=$(cat .node-version)"
node -p "const p=require('./package.json');'engines='+JSON.stringify(p.engines)+' packageManager='+p.packageManager"
grep -nE '^(engineStrict|minimumReleaseAge|saveExact)' pnpm-workspace.yaml
echo "## E1 engine check against the old Node 25.9.0 keg (unrunnable after the upgrade; pnpm reports it as 99999.0.0)"
PATH=/opt/homebrew/Cellar/node/25.9.0_1/bin:$PATH pnpm install --frozen-lockfile > $L/old.log 2>&1; rc=$?
grep -E 'ERR_PNPM|wanted' $L/old.log; echo "exit=$rc"
LOCK_BEFORE=$(shasum -a 256 pnpm-lock.yaml | cut -d' ' -f1)
run() { local n=$1; shift; echo "## $n: $*"; "$@" > $L/$n.log 2>&1; local rc=$?; grep -vE '^\s*$|Progress:' $L/$n.log | tail -${TAILN:-12}; echo "exit=$rc"; }
run G1 pnpm install --frozen-lockfile
echo "lockfile unchanged: $([ "$LOCK_BEFORE" = "$(shasum -a 256 pnpm-lock.yaml | cut -d' ' -f1)" ] && echo yes || echo NO)"
run G2 pnpm lint
run G3 pnpm format:check
TAILN=6 run G4 pnpm typecheck
echo "## G5: pnpm test"; pnpm test > $L/G5.log 2>&1; rc=$?; grep -E 'Test Files|Tests  |FAIL' $L/G5.log; echo "exit=$rc"
echo "## G6: pnpm build"; pnpm build > $L/G6.log 2>&1; rc=$?; grep -E 'build: Done|built in|error' $L/G6.log; echo "exit=$rc"
echo "## G7: pnpm start + HTTP probes"
python3 -I - "$R" "$L" <<'PY'
import subprocess, os, signal, time, urllib.request, urllib.error, sys
R,L=sys.argv[1],sys.argv[2]
p=subprocess.Popen(['pnpm','start'],cwd=R,stdout=open(L+'/G7.log','w'),stderr=subprocess.STDOUT,start_new_session=True)
def get(u,m='GET'):
    try:
        r=urllib.request.urlopen(urllib.request.Request(u,method=m),timeout=1); return r.status,r.read().decode()
    except urllib.error.HTTPError as e: return e.code,e.read().decode()
    except Exception as e: return type(e).__name__,''
urls=['http://127.0.0.1:3000/health/live','http://127.0.0.1:3000/health/ready','http://127.0.0.1:3100/health/live','http://127.0.0.1:3100/health/ready','http://127.0.0.1:4173/','http://127.0.0.1:4173/health.json','http://127.0.0.1:4173/health/ready']
ok=False
for _ in range(60):
    if all(get(u)[0]==200 for u in urls): ok=True; break
    if p.poll() is not None: break
    time.sleep(0.5)
for u in urls:
    s,b=get(u); print(s,u,'<html>' if b.lstrip().startswith('<') else b.strip()[:100])
s,b=get('http://127.0.0.1:3000/does-not-exist'); print(s,'/does-not-exist',b[:60])
alive=p.poll() is None
print('process alive during probes:',alive)
if alive: os.killpg(p.pid,signal.SIGINT); rc=p.wait(timeout=20)
else: rc=p.returncode
print('start exit after SIGINT:',rc)
print('RESULT:','PASS' if ok and alive else 'FAIL')
PY
sleep 1; grep -E 'stopped|ERR|rror' $L/G7.log | sed 's/^/  /'
echo "leftover listeners: $(lsof -nP -iTCP:3000,3100,4173 -sTCP:LISTEN 2>/dev/null | wc -l | tr -d ' ')"
echo "## git working-tree changes to lockfile/package.json since gates: $(git status --short pnpm-lock.yaml package.json)"
