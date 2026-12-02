#!/bin/zsh
# IMP-01 final verification in a clean copy. Usage: verify.sh <repo> <workdir> <node26bin>
set -u
REPO=$1; C=$2; NB=$3
rm -rf $C; mkdir -p $C
(cd $REPO && git ls-files -co --exclude-standard | grep -v '^docs/baseline/' | while IFS= read -r f; do [ -e "$f" ] && print -r -- "$f"; done | rsync -a --files-from=- . $C/)
cd $C
echo "## V0 environment"; date -u +%FT%TZ; uname -sm; echo "files: $(find . -type f | wc -l | tr -d ' ')"
echo "## V2 engine check (system Node $(/opt/homebrew/bin/node -v))"
PATH=/opt/homebrew/bin:/usr/bin:/bin pnpm install --frozen-lockfile 2>&1 | grep -E 'ERR_PNPM|wanted' ; echo "exit=${pipestatus[1]}"
export PATH=$NB:$PATH
echo "## V1 install (node $(node -v), pnpm $(pnpm -v))"
pnpm install --frozen-lockfile 2>&1 | grep -vE 'Progress|^\s*$|Content-addressable|Virtual store|cloned from'; echo "exit=${pipestatus[1]}"
echo "## V3 check"
pnpm check > check.log 2>&1; rc=$?
grep -E '^\$ |All matched|Test Files|Tests  |typecheck: Done' check.log; echo "exit=$rc"
echo "## V4 build"
pnpm build > build.log 2>&1; rc=$?
grep -E 'build: Done|built in|dist/' build.log; echo "exit=$rc"
echo "sourceMappingURL refs in web bundle: $(cat apps/web/dist/assets/*.js | grep -c sourceMappingURL)"
echo "## V5 start + probes"
python3 -I - "$C" <<'PY'
import subprocess, os, signal, time, urllib.request, urllib.error, sys, json
C=sys.argv[1]
p = subprocess.Popen(['pnpm','start'], cwd=C, stdout=open(C+'/start.log','w'), stderr=subprocess.STDOUT, start_new_session=True)
def get(u, method='GET'):
    try:
        r=urllib.request.urlopen(urllib.request.Request(u, method=method), timeout=1); return r.status, dict(r.headers), r.read().decode()
    except urllib.error.HTTPError as e: return e.code, dict(e.headers), e.read().decode()
    except Exception as e: return type(e).__name__, {}, ''
urls=['http://127.0.0.1:3000/health/live','http://127.0.0.1:3000/health/ready','http://127.0.0.1:3100/health/live','http://127.0.0.1:3100/health/ready','http://127.0.0.1:4173/','http://127.0.0.1:4173/health.json','http://127.0.0.1:4173/health/ready']
for _ in range(60):
    if all(get(u)[0]==200 for u in urls): break
    time.sleep(0.5)
for u in urls:
    s,h,b=get(u); print(s, u, h.get('Cache-Control',''), b.strip()[:110] if not b.lstrip().startswith('<') else '<html>')
s,h,b=get('http://127.0.0.1:3000/does-not-exist'); print(s, '/does-not-exist', b)
s,h,b=get('http://127.0.0.1:3100/health/live','POST'); print(s, 'POST worker /health/live')
os.killpg(p.pid, signal.SIGINT); p.wait(timeout=20); time.sleep(1)
PY
grep -E 'stopped' start.log | sed 's/^/  /'
echo "leftover listeners: $(lsof -nP -iTCP:3000,3100,4173 -sTCP:LISTEN | wc -l | tr -d ' ')"
echo "## V6 dev + probes"
python3 -I - "$C" <<'PY'
import subprocess, os, signal, time, urllib.request, sys
C=sys.argv[1]
p = subprocess.Popen(['pnpm','dev'], cwd=C, stdout=open(C+'/dev.log','w'), stderr=subprocess.STDOUT, start_new_session=True)
def st(u):
    try: return urllib.request.urlopen(u, timeout=1).status
    except Exception as e: return getattr(e,'code',type(e).__name__)
urls=['http://127.0.0.1:3000/health/ready','http://127.0.0.1:3100/health/ready','http://127.0.0.1:5173/','http://127.0.0.1:5173/health/ready','http://127.0.0.1:5173/src/App.tsx']
for _ in range(60):
    r=[st(u) for u in urls]
    if all(x==200 for x in r): break
    time.sleep(0.5)
for u,x in zip(urls,r): print(x,u)
os.killpg(p.pid, signal.SIGINT); p.wait(timeout=20); time.sleep(1)
PY
echo "leftover listeners: $(lsof -nP -iTCP:3000,3100,5173 -sTCP:LISTEN | wc -l | tr -d ' ')"
echo "## V7 supply-chain config"; grep -nE 'minimumReleaseAge|allowBuilds|esbuild|Exclude' pnpm-workspace.yaml
