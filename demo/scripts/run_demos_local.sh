#!/usr/bin/env bash
# Run the isolated demonstrations end to end on a disposable Linux machine or CI runner
# (NOT your workstation, never a production host). Phase 1 (network needed): installs n8n
# 2.30.3 into a temp folder unless N8N_DIR is given. Phase 2 (no network): the script re-enters
# itself in a private network + mount namespace (unshare) where only loopback exists and
# /etc/hosts is a private bind-mounted copy mapping the mocked API hosts to 127.0.0.1. The real
# /etc/hosts is not edited. Inside, it starts the HTTPS/Ollama mocks (bound to 127.0.0.1), a
# throwaway PostgreSQL (Demo C) and an isolated n8n, proves isolation with negative probes that
# bypass any proxy (check_isolation.js), runs the scenarios, then stops everything.
#
# Egress is therefore denied by the kernel, not by proxy settings: no interface but loopback,
# no route, no DNS. The dead proxy (127.0.0.1:9) is kept only as defence in depth. Every request
# the mocks receive is logged and checked (check_egress.js).
#
# Any FINDING (regression in the system under test) or FAIL makes the run exit nonzero.
# DEMO_ALLOW_FINDINGS=1 is for an explicit historical/diagnostic run only.
#
# Needs: Linux, Node 22.22+ (n8n 2.30.3 requires it), openssl, root or sudo, util-linux unshare; python3 if iproute2 is
# missing; PostgreSQL 14+ binaries for Demos C and D; free ports 443, 5433, 5678, 5679, 5690, 8000, 11434.
# Env: DEMOS="a b c d" (default all), N8N_DIR=<folder with node_modules/n8n> skips the install,
#      RESULTS_DIR=<folder> (default demo/results), ISOLATE_NET=0 runs without the namespace
#      (development only: /etc/hosts is edited and egress is only observed, not enforced),
#      STAY_UP=1 leaves everything running (requires ISOLATE_NET=0).
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
RUN="${RUN_DIR:-$(mktemp -d /tmp/p12-demos.XXXX)}"
DEMOS="${DEMOS:-a b c d}"
RESULTS="${RESULTS_DIR:-$REPO/demo/results}"
SUDO=""; [ "$(id -u)" -eq 0 ] || SUDO="sudo"
ISOLATE_NET="${ISOLATE_NET:-1}"; IN_NETNS="${P12_IN_NETNS:-0}"; export ISOLATE_NET
[ "${STAY_UP:-0}" = "1" ] && [ "$ISOLATE_NET" = "1" ] && { echo "STAY_UP=1 needs ISOLATE_NET=0"; exit 1; }
MOCKED_HOSTS="sheets.googleapis.com oauth2.googleapis.com www.googleapis.com api.telegram.org api.openai.com"
# api.anthropic.com is deliberately NOT mapped: no demo calls it, and mapping it can cut off
# tools on the same machine that talk to that API.
PG_BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
PG_USER="$(id -un)"; [ "$(id -u)" -eq 0 ] && PG_USER=postgres
pg() { if [ "$(id -u)" -eq 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
# PostgreSQL data and socket live in their own folder. As root the server runs as "postgres", which
# may not be able to enter the run folder (on GitHub runners it sits under /home/runner, mode 750),
# so that folder is created under /tmp; PGROOT overrides it.
PGROOT="${PGROOT:-$RUN/pgroot}"

cleanup() {
  set +e
  [ "${STAY_UP:-0}" = "1" ] && { echo "== STAY_UP=1: services left running; run folder $RUN"; return; }
  [ -n "${N8N_PID:-}" ] && kill "$N8N_PID" 2>/dev/null
  [ -n "${MOCK_PID:-}" ] && $SUDO kill "$MOCK_PID" 2>/dev/null
  [ -d "$PGROOT/pg" ] && pg "$PG_BIN/pg_ctl" -D "$PGROOT/pg" -m fast stop >/dev/null 2>&1
  case "$PGROOT" in /tmp/p12-pg.*) rm -rf "$PGROOT";; esac
  [ "$IN_NETNS" = "1" ] || $SUDO sed -i '/p12-demo-mock$/d' /etc/hosts
}
trap cleanup EXIT
mkdir -p "$RUN" "$RESULTS"; chmod 755 "$RUN"
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=22)?0:1)' || { echo "Node $(node -v) is too old: n8n 2.30.3 needs Node 22.22 or newer"; exit 1; }
echo "== run folder: $RUN; demos: $DEMOS"

N8N_DIR="${N8N_DIR:-$RUN/n8n}"
if [ ! -x "$N8N_DIR/node_modules/.bin/n8n" ]; then
  echo "== installing n8n 2.30.3 (a few minutes)"
  mkdir -p "$N8N_DIR"
  printf '{"private":true,"dependencies":{"n8n":"2.30.3"},"overrides":{"xlsx":"0.18.5"}}\n' > "$N8N_DIR/package.json"
  (cd "$N8N_DIR" && npm install --no-audit --no-fund --loglevel=error)
fi
N8N="$N8N_DIR/node_modules/.bin/n8n"

if [ "$ISOLATE_NET" = "1" ] && [ "$IN_NETNS" != "1" ]; then
  echo "== phase 2: re-entering in a private network + mount namespace (loopback only)"
  trap - EXIT
  exec $SUDO env PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin" HOME="${HOME:-/root}" P12_IN_NETNS=1 ORIG_PROXY="${HTTPS_PROXY:-${https_proxy:-}}" \
    N8N_DIR="$N8N_DIR" RUN_DIR="$RUN" DEMOS="$DEMOS" RESULTS_DIR="$RESULTS" PG_BIN="$PG_BIN" \
    DEMO_ALLOW_FINDINGS="${DEMO_ALLOW_FINDINGS:-}" \
    unshare --net --mount --propagation private bash "$0"
fi
if [ "$IN_NETNS" = "1" ]; then
  if command -v ip >/dev/null 2>&1; then ip link set lo up; else python3 -I "$REPO/demo/scripts/loopback_up.py" >/dev/null; fi
fi

echo "== certificates, fixtures, host mapping"
"$REPO/demo/scripts/gen_certs.sh" "$RUN/certs" >/dev/null
node "$REPO/demo/scripts/prepare_demo.js" --out "$RUN" --demo "$(echo $DEMOS | tr ' ' ',')" --n8n http://127.0.0.1:5678 --pg-port 5433 --ollama http://127.0.0.1:11434 --paperless http://127.0.0.1:8000
cp "$REPO/demo/fixtures/llm_responses.json" "$RUN/state/llm_responses.json"
if [ "$IN_NETNS" = "1" ]; then
  printf '127.0.0.1 localhost\n::1 localhost\n127.0.0.1 %s p12-demo-mock\n' "$MOCKED_HOSTS" > "$RUN/hosts"
  mount --bind "$RUN/hosts" /etc/hosts   # private to this mount namespace
else
  grep -q "p12-demo-mock$" /etc/hosts || echo "127.0.0.1 $MOCKED_HOSTS p12-demo-mock" | $SUDO tee -a /etc/hosts >/dev/null
fi

echo "== mock APIs"
$SUDO node "$REPO/demo/mock/mock_server.js" --state "$RUN/state" --port 443 --cert "$RUN/certs" --ollama-port 11434 --paperless-port 8000 > "$RUN/mock.log" 2>&1 &
MOCK_PID=$!
if [ "$IN_NETNS" = "1" ]; then
  echo "== network isolation probes (must all be blocked)"
  NODE_EXTRA_CA_CERTS="$RUN/certs/ca.crt" node "$REPO/demo/scripts/check_isolation.js" --results "$RESULTS" || { echo "network isolation NOT proven; stopping"; exit 1; }
else
  printf '{"enforced": false, "note": "ISOLATE_NET=0: egress observed by the mocks only, not enforced"}\n' > "$RESULTS/network_isolation.json"
fi

if [[ " $DEMOS " == *" c "* || " $DEMOS " == *" d "* ]]; then
  echo "== throwaway PostgreSQL on 127.0.0.1:5433"
  [ -x "$PG_BIN/initdb" ] || { echo "PostgreSQL binaries not found (set PG_BIN)"; exit 1; }
  if [ "$(id -u)" -eq 0 ] && ! runuser -u postgres -- test -x "$RUN"; then PGROOT="$(mktemp -d /tmp/p12-pg.XXXX)"; fi
  mkdir -p "$PGROOT/pg" "$PGROOT/pgsock"; [ "$(id -u)" -eq 0 ] && chown postgres "$PGROOT" "$PGROOT/pg" "$PGROOT/pgsock"
  pg "$PG_BIN/initdb" -D "$PGROOT/pg" -U "$PG_USER" --auth=trust >/dev/null || { echo "initdb failed in $PGROOT/pg"; exit 1; }
  pg "$PG_BIN/pg_ctl" -D "$PGROOT/pg" -o "-p 5433 -k $PGROOT/pgsock -c listen_addresses=127.0.0.1" -l "$PGROOT/pgsock/pg.log" start >/dev/null || { echo "PostgreSQL did not start; log:"; tail -20 "$PGROOT/pgsock/pg.log"; exit 1; }
  for i in $(seq 1 30); do pg "$PG_BIN/pg_isready" -h 127.0.0.1 -p 5433 >/dev/null 2>&1 && break; sleep 1; done
  pg "$PG_BIN/psql" -h 127.0.0.1 -p 5433 -U "$PG_USER" -d postgres -qc "CREATE ROLE p12demo LOGIN PASSWORD 'demo-only'" -c "CREATE DATABASE p12demo OWNER p12demo"
  PGPASSWORD=demo-only "$PG_BIN/psql" -h 127.0.0.1 -p 5433 -U p12demo -d p12demo -q -v ON_ERROR_STOP=1 -f "$REPO/demo/fixtures/schema.sql"
fi

export N8N_USER_FOLDER="$RUN/home" N8N_ENCRYPTION_KEY="demo-only-encryption-key" N8N_RUNNERS_ENABLED=true
export N8N_DIAGNOSTICS_ENABLED=false N8N_VERSION_NOTIFICATIONS_ENABLED=false N8N_PERSONALIZATION_ENABLED=false
export N8N_LISTEN_ADDRESS=127.0.0.1 N8N_HOST=127.0.0.1 N8N_PORT=5678 N8N_PROTOCOL=http WEBHOOK_URL=http://127.0.0.1:5678/ N8N_SECURE_COOKIE=false
export NODE_EXTRA_CA_CERTS="$RUN/certs/ca.crt" NODE_FUNCTION_ALLOW_BUILTIN=crypto GENERIC_TIMEZONE=UTC TZ=UTC
# Egress control: dead proxy for everything except the mocks and localhost.
export HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 http_proxy=http://127.0.0.1:9 https_proxy=http://127.0.0.1:9
export NO_PROXY="127.0.0.1,localhost,$(echo $MOCKED_HOSTS | tr ' ' ',')" no_proxy="127.0.0.1,localhost,$(echo $MOCKED_HOSTS | tr ' ' ',')"
# Some clients read the global-agent variables instead; point them at the same dead proxy.
export GLOBAL_AGENT_HTTP_PROXY=http://127.0.0.1:9 GLOBAL_AGENT_HTTPS_PROXY=http://127.0.0.1:9 GLOBAL_AGENT_NO_PROXY="$NO_PROXY"

echo "== isolated n8n: import and publish"
mkdir -p "$RUN/home"
"$N8N" import:credentials --input="$RUN/credentials.json"
for f in "$RUN"/workflows/*.json; do "$N8N" import:workflow --input="$f" >/dev/null; done
for key in sink approval_caller msc gate callback done_handler verify ping_intake sms_intake ler failing; do
  id="$(node -e "const i=require(process.argv[1]); process.stdout.write(i[process.argv[2]]||'')" "$RUN/ids.json" "$key")"
  [ -n "$id" ] && "$N8N" publish:workflow --id="$id" >/dev/null
done
"$N8N" start > "$RUN/n8n.log" 2>&1 &
N8N_PID=$!
for i in $(seq 1 120); do curl -sf --noproxy '*' http://127.0.0.1:5678/healthz >/dev/null && break; sleep 2; done
curl -sf --noproxy '*' http://127.0.0.1:5678/healthz >/dev/null || { echo "n8n did not start"; tail -30 "$RUN/n8n.log"; exit 1; }
cat > "$RUN/env.sh" <<EOF
export N8N_USER_FOLDER="$RUN/home" N8N_ENCRYPTION_KEY="demo-only-encryption-key" N8N_RUNNERS_ENABLED=true NODE_EXTRA_CA_CERTS="$RUN/certs/ca.crt" NODE_FUNCTION_ALLOW_BUILTIN=crypto
export HTTP_PROXY=$HTTP_PROXY HTTPS_PROXY=$HTTPS_PROXY http_proxy=$HTTP_PROXY https_proxy=$HTTPS_PROXY NO_PROXY="$NO_PROXY" no_proxy="$NO_PROXY" GLOBAL_AGENT_HTTP_PROXY=$HTTP_PROXY GLOBAL_AGENT_HTTPS_PROXY=$HTTPS_PROXY GLOBAL_AGENT_NO_PROXY="$NO_PROXY" N8N_RUNNERS_BROKER_PORT=5690 TZ=UTC GENERIC_TIMEZONE=UTC
EOF
[ "${STAY_UP:-0}" = "1" ] && { echo "== up; source $RUN/env.sh for CLI access"; trap - EXIT; exit 0; }

status=0
for d in $DEMOS; do
  echo "== scenario $d"
  DEMO_CLI_BROKER_PORT=5690 node "$REPO/demo/scripts/run_demo_$d.js" --state "$RUN/state" --results "$RESULTS" --cli "$N8N" || status=1
done
node "$REPO/demo/scripts/check_egress.js" --state "$RUN/state" --results "$RESULTS" || status=1
exit $status
