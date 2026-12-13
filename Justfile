default: serve

# Run the agent. `obelisknet-local serve` provides the session database and the LLM
# integration in front of OBELISKNET_LOCAL_LLM_BASE_URL (see .envrc-example / the README;
# scripts/with-integrations.sh, LOCAL_INTEGRATIONS=false keeps DATABASE_URL and
# LLM_BASE_URL as set). JS components need no build step.
serve:
  ./scripts/with-integrations.sh obelisk server run --dev -d deployment.toml --app-config app.toml --server-config server.toml

# Run with a scripted mock LLM: watch the whole loop drive a turn (a fetch_url
# tool call + its real result + a final answer) with NO LLM endpoint, key, or
# provider. See src/activity/llm-chat-mock.js.
# Its sessions live apart from `just serve`'s, under the mock app's data dir.
serve-mock:
  OBELISKNET_LOCAL_SQL_DB=${OBELISKNET_LOCAL_SQL_DB:-${XDG_DATA_HOME:-$HOME/.local/share}/obelisk/apps/demo-agent/sql/app.sqlite} ./scripts/with-integrations.sh bash test/run-mock.sh server run --dev

# Compile, link and policy-check both deployments
verify:
  #!/usr/bin/env bash
  set -euo pipefail
  # verify resolves env but opens no connection: any URL fits.
  export DATABASE_URL=${DATABASE_URL:-http://127.0.0.1:9198}
  obelisk server verify --dev --skip-db --app-config app.toml -d deployment.toml --server-config server.toml
  bash test/run-mock.sh server verify --dev --skip-db

# Unit tests: pure logic, runnable offline (no Obelisk, no network).
test:
  node --test src/workflow/session-logic.test.js
  node --test src/shared/session-state.test.js
  node --test src/shared/session-timeline.test.js
  node --test src/shared/model-catalog.test.js
  node --test src/activity/fetch-url.test.js
  node --test src/activity/llm-chat-mock.test.js
  node --test src/activity/llm-chat-cache.test.js
  node --test src/webhook/ui/shell.test.js
  node --test src/webhook/lib/watch.test.js
  node --test src/webhook/lib/runs.test.js
  node --test src/activity/llm-history.test.js
  node --test src/activity/db/append.test.js
  node --test src/activity/tools/tools.test.js

# End-to-end: run the mock deployment on a throwaway server and drive one turn
# (a real fetch_url tool call to the dummy /demo webhook + the final answer).
test-e2e:
  ./scripts/e2e-mock.sh
