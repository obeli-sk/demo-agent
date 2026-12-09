#!/usr/bin/env bash
# End-to-end smoke test: runs the mock deployment on a throwaway server and
# drives one turn through the webhook API, asserting the mock LLM's fetch_url
# tool call ran for real and its result reached the final answer.
#
# Usage: ./scripts/e2e-mock.sh
# Requires: obelisk, obelisknet-local, curl, jq (via `nix develop`). fetch_url targets the dummy /demo webhook.
# Ports default to non-standard ones so a local dev server can keep running;
# override with E2E_API_PORT, E2E_WEBUI_PORT, E2E_WEBHOOK_PORT, E2E_SQL_PORT, E2E_LLM_PORT.

set -euo pipefail
cd "$(dirname "$0")/.."

API_PORT="${E2E_API_PORT:-15005}"
WEBUI_PORT="${E2E_WEBUI_PORT:-18080}"
WEBHOOK_PORT="${E2E_WEBHOOK_PORT:-19090}"
DEMO_PORT="$((WEBHOOK_PORT + 1))"
SQL_PORT="${E2E_SQL_PORT:-19198}"
LLM_PORT="${E2E_LLM_PORT:-19190}"
TIMEOUT_SECS="${E2E_TIMEOUT_SECS:-60}"
WEBHOOK="http://127.0.0.1:${WEBHOOK_PORT}"

TMP="$(mktemp -d)"
cat > "$TMP/server.toml" <<EOF
api.listening_addr = "127.0.0.1:${API_PORT}"
webui.listening_addr = "127.0.0.1:${WEBUI_PORT}"
http_server.internal.listening_addr = "127.0.0.1:${WEBHOOK_PORT}"
http_server.external.listening_addr = "127.0.0.1:${DEMO_PORT}"
http_server.external.public_url = "http://127.0.0.1:${DEMO_PORT}/"

[database.sqlite]
directory = "$TMP/sqlite"
EOF

unset FETCH_ALLOWED_HOST MOCK_FETCH_URL DATABASE_URL LLM_BASE_URL LOCAL_INTEGRATIONS
DEMO_BASE="http://127.0.0.1:${DEMO_PORT}"

# Integrations with a fresh session database on their own ports, so a dev `just serve` can keep running.
OBELISKNET_LOCAL_SQL_LISTEN="127.0.0.1:${SQL_PORT}" OBELISKNET_LOCAL_SQL_DB="$TMP/sessions.db" \
    OBELISKNET_LOCAL_LLM_LISTEN="127.0.0.1:${LLM_PORT}" ./scripts/with-integrations.sh \
    bash test/run-mock.sh server run --dev --server-config "$TMP/server.toml" > "$TMP/server.log" 2>&1 &
SERVER_PID=$!
WATCH_PID=""

cleanup() {
    if [[ -n "$WATCH_PID" ]]; then
        kill "$WATCH_PID" 2>/dev/null || true
        wait "$WATCH_PID" 2>/dev/null || true
    fi
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
    rm -rf "$TMP"
}
trap cleanup EXIT

fail() {
    echo "FAIL: $*" >&2
    echo "--- server log (tail) ---" >&2
    tail -n 50 "$TMP/server.log" >&2
    exit 1
}

deadline=$((SECONDS + TIMEOUT_SECS))
until curl -sf "$WEBHOOK/api/models" > /dev/null; do
    kill -0 "$SERVER_PID" 2>/dev/null || fail "server exited during startup"
    ((SECONDS < deadline)) || fail "server not ready within ${TIMEOUT_SECS}s"
    sleep 1
done

# The picker lists the mock model, served by the dummy page as the mock's LLM integration.
MODELS="$(curl -sf "$WEBHOOK/api/models")"
jq -e '.models == [{id: "mock", label: "mock LLM", api_type: "openai-chat-completions", apis: []}]' <<<"$MODELS" >/dev/null \
    || fail "unexpected models: $MODELS"

PUBLIC_STATUS="$(curl -s -o /dev/null -w '%{http_code}' "$DEMO_BASE/api/models")"
[[ "$PUBLIC_STATUS" == 404 ]] || fail "agent UI leaked onto the public listener: $PUBLIC_STATUS"

EXECUTION_ID="$(curl -sf -X POST "$WEBHOOK/api/submit" \
    -d '{"prompt":"e2e: demonstrate a tool call","backend":"mock"}' | jq -er .execution_id)" \
    || fail "submit failed"
echo "submitted $EXECUTION_ID"

deadline=$((SECONDS + TIMEOUT_SECS))
while true; do
    RUN="$(curl -sf "$WEBHOOK/api/runs/$EXECUTION_ID" || true)"
    if [[ -n "$RUN" ]] && jq -e '.transcript.timeline | any(.turn_complete)' <<< "$RUN" > /dev/null; then
        break
    fi
    ((SECONDS < deadline)) || fail "turn did not complete within ${TIMEOUT_SECS}s; last run: ${RUN:0:2000}"
    sleep 1
done

jq -e '[.transcript.timeline[] | select(.kind == "error")] | length == 0' <<< "$RUN" > /dev/null \
    || fail "agent errors: $(jq -c '[.transcript.timeline[] | select(.kind == "error")]' <<< "$RUN")"
jq -e '[.transcript.timeline[] | select(.kind == "reply")][0].tool_calls[0].name == "fetch_url"' <<< "$RUN" > /dev/null \
    || fail "first reply is not a fetch_url tool call: $(jq -c '[.transcript.timeline[] | select(.kind == "reply")][0]' <<< "$RUN")"
jq -e '[.transcript.timeline[] | .tool_calls[]? | select(.name == "fetch_url") | .result.ok // empty] | any(fromjson | .status == 200)' <<< "$RUN" > /dev/null \
    || fail "no successful fetch_url result: $(jq -c '.transcript.timeline' <<< "$RUN" | head -c 2000)"
# The final answer quotes the status, which the mock reads back from the session database's history.
FINAL="$(jq -r '.transcript.timeline | map(select(.turn_complete)) | last | .response' <<< "$RUN")"
[[ "$FINAL" == *"returned HTTP 200"* ]] || fail "unexpected final answer: $FINAL"

echo "PASS: $FINAL"

RUNS="$(curl -sf "$WEBHOOK/api/runs")" || fail "listing runs failed"
jq -e --arg id "$EXECUTION_ID" 'any(.runs[]; .id == $id)' <<< "$RUNS" > /dev/null \
    || fail "session missing from the list: ${RUNS:0:2000}"

statuses_seen() { grep -c '^event: statuses' "$TMP/watch.log" || true; }
curl --silent --show-error --no-buffer --max-time "$TIMEOUT_SECS" \
    "$WEBHOOK/api/watch?run=$EXECUTION_ID" > "$TMP/watch.log" &
WATCH_PID=$!
deadline=$((SECONDS + TIMEOUT_SECS))
until (( $(statuses_seen) > 0 )); do
    kill -0 "$WATCH_PID" 2>/dev/null || fail "watch closed before initial statuses"
    ((SECONDS < deadline)) || fail "watch sent no initial statuses"
    sleep 0.1
done
initial="$(statuses_seen)"

jq -nc --arg offer "$(jq -er '.transcript.input_offer.id' <<< "$RUN")" \
    '{offer_id:$offer,input:{prompt:{id:"watch-turn",text:"e2e: another tool call"}}}' | \
    curl -sf -X POST "$WEBHOOK/api/input/$EXECUTION_ID" --data-binary @- > /dev/null \
    || fail "second turn submission failed"
deadline=$((SECONDS + TIMEOUT_SECS))
until (( $(statuses_seen) > initial )); do
    kill -0 "$WATCH_PID" 2>/dev/null || fail "watch closed before the second turn changed the run"
    ((SECONDS < deadline)) || fail "watch sent no statuses for the second turn"
    sleep 0.1
done
echo "PASS: watch streams statuses as the run changes"

# The second turn reads the first from the LLM history table: it completes too.
deadline=$((SECONDS + TIMEOUT_SECS))
while true; do
    RUN="$(curl -sf "$WEBHOOK/api/runs/$EXECUTION_ID" || true)"
    if [[ -n "$RUN" ]] && jq -e '[.transcript.timeline[] | select(.turn_complete)] | length == 2' <<< "$RUN" > /dev/null; then
        break
    fi
    ((SECONDS < deadline)) || fail "second turn did not complete; last run: ${RUN:0:2000}"
    sleep 1
done
jq -e '[.transcript.timeline[] | select(.kind == "error")] | length == 0' <<< "$RUN" > /dev/null \
    || fail "agent errors: $(jq -c '[.transcript.timeline[] | select(.kind == "error")]' <<< "$RUN")"
echo "PASS: second turn completed from the stored history"
