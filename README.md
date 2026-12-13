# demo-agent

> [!NOTE]
> **Preview / template.** A minimal starting point for building an agent on
> [Obelisk](https://obeli.sk). Copy it, add your own tools, and change the prompt.

A durable Obelisk workflow that *is* an agent loop, written entirely in
JavaScript (no build step). It records a provider-neutral chat history in LLM
execution events, calls an LLM, dispatches the tools the model asks for, and stays
live between turns on a user-input offer.

## Deploying to Obelisk Cloud

### 1. Clone and name the app

Install the Obelisk CLI.

```sh
git clone https://github.com/obeli-sk/demo-agent.git
cd demo-agent
obelisk generate app-name --update-app-config # writes a unique name to `app.toml`
```

To leave `app.toml` unchanged, export the name instead. It takes precedence over
`app_name` in `app.toml`, so keep it exported, or pass `--app NAME`, for later
`obelisk cloud` commands.

```sh
export OBELISK_APP_NAME=$(obelisk generate app-name)
```

### 2. Push the app

```sh
obelisk cloud app push
```

This uploads `app.toml`, `deployment.toml`, the JavaScript sources and the
database migrations, then activates the deployment. The app uses the cloud's
built-in integrations: the LLM (`LLM_BASE_URL`), its own SQL database
(`DATABASE_URL`), a headless browser (`BROWSER_URL`, on a 512 MiB VM) and email to
you (`EMAIL_URL`). Run the same push command after editing the app to
update it.

### 3. Open the agent

```sh
obelisk cloud app status
```

Open the **Internal webhooks** URL from the output and sign in. Choose a model,
then try:

> Open https://obeli.sk in the browser, read the front page and email me a
> three-line summary. Remember that I prefer short summaries.

The browser, email and note tool calls and their results appear in the
conversation. Pages the browser may load are listed in `app.toml` under
`[[cloud.integrations.browser.allowed_host]]`: add the sites your agent should
read, then push again.

## Architecture

These tools ship as examples:

- **`fetch_url`** — a GET-only HTTP tool (an activity). The template's example of
  the generic tool contract: one activity, a JSON object in, a JSON object out.
- **`browser_open`, `browser_steps`, `browser_close`** — a headless browser
  session over the browser integration. The session belongs to the chat session's
  workflow, so the model opens it once and drives it over several calls (go to a
  page, click, fill a form, read the page as markdown).
- **`send_email`** — mail to the app's owner over the email integration, with an
  idempotency key derived from the message so a retried activity sends it once.
- **`save_note`, `search_notes`** — memory across sessions, in the app's SQL
  database (`migrations/V2__notes.sql`).
- **`ask_user`** — a human-in-the-loop gate. Not an HTTP tool: the workflow
  intercepts it and drives the `ask-user` stub, publishing the question to the UI
  and blocking until you answer.

It is a stripped-down sibling of `apps/workflow-agent` (which adds a whole bash
VFS, MCP, GitHub mounts, peer sessions, and deployment editing). Everything here
is the essential skeleton: the durable loop, the stub input protocol, the
session database, the multi-provider LLM client, and a web UI.

Durable execution and the app database split the work. The workflow drives the
loop and waits on stubs for user input; everything a session publishes (the
transcript) and every accepted LLM exchange (the history each completion
rebuilds its request from) is appended to the SQL integration by the
`db_append` activity, keyed by position so a retried append inserts nothing
twice. The UI lists and renders sessions from the database, so a transcript
outlives its execution: once retention removes a finished execution, its
session shows as archived.

Each visible tab follows one `/api/watch` SSE stream for run statuses. Every
append is a child execution, so it changes the session's status version and
the UI reloads the selected transcript, with slower polling as a safety net and
regular polling when streaming is unavailable.

```
webhook (src/webhook/ui-api.js) ── HTTP ──> browser SPA (src/webhook/ui/shell.js)
      │  schedule / cancel / inject input / answer
      ▼
workflow  (src/workflow/session.js)  ── the agent loop, one durable execution/session
      │        ├── db.append ──> SQL (src/activity/db/) ──> UI reads the transcript
      │        └── ask_user ──> stub (ask-user)  ── human-in-the-loop
      ├── llm.completion   (src/activity/llm-chat.js)     ── the model
      └── tool dispatch    (src/workflow/tools.js, src/activity/fetch-url.js,
                            src/activity/tools/*.js)  ── HTTP, browser, email, notes
config.discover (src/activity/config-discover.js)          ── tools + prompt + budget
```

The contract between all of these is the WIT in `src/wit/`. The
`session-input` the UI injects is defined in
[`src/wit/deps/demo-agent_stub/stub.wit`](src/wit/deps/demo-agent_stub/stub.wit);
the `session-event` rows the workflow appends, in
[`src/wit/deps/demo-agent_db/db.wit`](src/wit/deps/demo-agent_db/db.wit). The
schema is in [`migrations/`](migrations).

## Running locally

With Obelisk, [`obelisknet-local`](https://github.com/obeli-sk/obelisknet-local)
and `just` installed (`nix develop` provides all three), configure the LLM
endpoint and start the server.

```sh
export OBELISKNET_LOCAL_LLM_BASE_URL=https://openrouter.ai/api/v1  # any OpenAI- or Anthropic-compatible endpoint
export OBELISKNET_LOCAL_LLM_API_KEY=...                            # if the endpoint needs one
just serve
```

`just serve` runs `obelisknet-local serve` next to Obelisk. It serves the
integrations declared in `app.toml` on the cloud's ports: the session database on
`DATABASE_URL=http://127.0.0.1:9198`, applying the migrations declared in
`app.toml` (the file is where `obelisk cloud app db pull --sql` restores the
cloud database, so a pulled copy can be browsed locally), and the LLM
integration on `LLM_BASE_URL=http://127.0.0.1:9190/v1` in front of
`OBELISKNET_LOCAL_LLM_BASE_URL`, and the headless browser on
`BROWSER_URL=http://127.0.0.1:9195` (`server.toml` names it as an integration
origin, so Obelisk tells it which execution asks). Email is cloud-only: locally
`send_email` reports it unavailable. To use services of your own instead, set
`LOCAL_INTEGRATIONS=false` with `DATABASE_URL`, `LLM_BASE_URL` and `BROWSER_URL`.

Open <http://localhost:9091> and start a conversation. Ask the agent to call
`fetch_url` or try `ask_user` and answer its question inline. Use Stop to
interrupt a turn or Cancel to end the run. A session ends with an idle timeout
after seven days without a prompt or an answer to `ask_user`.

The agent UI uses the `internal` listener. `just serve` and `just serve-mock`
use `--dev` for local access without credentials; keep this listener on localhost.
Both use Obelisk's default server settings. On Linux, SQLite data lives in
`${XDG_DATA_HOME:-$HOME/.local/share}/obelisk/apps/demo-agent/sqlite/`, and logs
go to the console.
The live app leaves the public `external` listener closed. The mock app exposes
only its dummy `/demo` page there.
Its `EXTERNAL_BASE_URL` comes from the server's `http-server-url` source, so
the mock URL and fetch permission follow the configured listener and public URL.

### Try it with no LLM (`just serve-mock`)

To see the whole loop drive a turn without any LLM setup, run the mock
deployment:

```sh
just serve-mock            # uses the mock TOMLs in test/
```

It swaps only the LLM client for a scripted stand-in
([`src/activity/llm-chat-mock.js`](src/activity/llm-chat-mock.js)) that replies with a
`fetch_url` tool call to a dummy `/demo` webhook on the same server
([`src/webhook/demo-page.js`](src/webhook/demo-page.js)), then, once the real durable
tool result comes back, a final answer citing the fetched HTTP status. No LLM
endpoint, key, or catalog is needed. Submit any
prompt at <http://localhost:9091> and watch the tool call and final answer appear. This is
the fastest way to see the architecture end to end, and it documents the
`llm/chat.completion` contract by example.

## LLM endpoint

The agent talks to models only through the LLM integration at `LLM_BASE_URL`
(including the version path, as OpenAI SDKs expect): the account's `llm`
integration declared in `app.toml` in the cloud, `obelisknet-local serve`
locally. The integration holds the provider key, so the agent sends none.

The model picker and the LLM activity list models from
`GET <LLM_BASE_URL>/models`. The list starts with `default`, the account's
default model, when one is configured. The UI's api picker can choose the API
per session (`anthropic-messages`, `openai-chat-completions` or
`openai-responses`); without a choice the first supported API the integration
advertises in the model list's `obelisk_apis` applies, else OpenAI chat
completions. The mock deployment lists its one mock model from the dummy
`demo_page` webhook.

Locally, `OBELISKNET_LOCAL_LLM_BASE_URL` names the provider behind the integration:
[OpenRouter](https://openrouter.ai) (`https://openrouter.ai/api/v1` with
`OBELISKNET_LOCAL_LLM_API_KEY`), any OpenAI/Anthropic-compatible endpoint (vLLM,
Ollama, the provider directly), or the sibling
[`agent-backed-llm-server`](https://github.com/obeli-sk/agent-backed-llm-server)
at `http://127.0.0.1:9290/v1`.

## Adding a tool

Three edits:

1. **Write the activity.** Use the `fetch_url` contract: a default export
   `run(args-json: string) -> result<string, string>` that parses the model's
   tool input from `args-json` and returns its result as JSON text. Copy
   [`src/activity/fetch-url.js`](src/activity/fetch-url.js) as a starting point.
2. **Deploy it.** Add an `[[activity_js]]` block in
   [`deployment.toml`](deployment.toml) (its own FFQN, `params`/`return_type`,
   and any `allowed_host` grants).
3. **Link and register it.** Import the activity in
   [`src/workflow/tools.js`](src/workflow/tools.js) and add its FFQN to the `TOOL_IMPLS`
   map, then append an entry to the `TOOLS_JSON` default in `deployment.toml`
   (or set the `TOOLS_JSON` env var):

   ```json
   { "name": "my_tool", "ffqn": "demo-agent:tools/http.my-tool",
     "description": "what it does", "schema": { "type": "object", "properties": { ... } } }
   ```

The workflow reads `TOOLS_JSON` at session start, resolves each entry's FFQN to
the activity imported in `src/workflow/tools.js`, offers the tool to the model
alongside `ask_user`, and dispatches a `tool_use` by calling that activity with
the input serialized as its single argument. The `schema` is the JSON Schema the
model sees for the tool's input.

Tools are statically imported rather than dispatched with
`dynamic.call(ffqn, ...)`, so Obelisk verifies every tool target when the
deployment starts. `TOOLS_JSON` still decides which of the linked tools the model
is offered, and with what description and schema, without a workflow edit; an
entry naming an FFQN the workflow does not import fails the session at start
with that FFQN and the linked set.

Network reach is exactly what the tool's `allowed_host` grants (and its mirror in
`app.toml`). `fetch_url` defaults to `https://obeli.sk` only; widen
`FETCH_ALLOWED_HOST` or add grants for the hosts your agent should reach.

## Configuration

Runtime settings use env vars with defaults in `deployment.toml`. Self API and Web UI
addresses are internal public-env sources declared in `app.toml`:

| Var | Default | Meaning |
|-----|---------|---------|
| `LLM_BASE_URL` | `obelisknet-local` locally; supplied by cloud | The LLM integration's URL including the version path |
| `MAX_STEPS` | `10` | model invocations per turn |
| `TOOLS_JSON` | all seven tools | model-facing tool registry |
| `SYSTEM_PROMPT` | built-in | base system prompt |
| `FETCH_ALLOWED_HOST` | `https://obeli.sk` | fetch_url's allowed host pattern (wildcards allowed) |
| `DATABASE_URL` | `obelisknet-local` locally; supplied by cloud | The session database's Hrana URL |
| `BROWSER_URL` | `obelisknet-local` locally; supplied by cloud | The browser integration |
| `EMAIL_URL` | supplied by cloud; not served locally | The email integration |
| `OBELISK_API_URL` | API listener URL | Obelisk supplies the agent's own instance (UI + control) |
| `OBELISK_UI_URL` | Web UI listener URL | Obelisk supplies browser links; ObeliskNet sets the public URL |

## Tests

`just test` runs the offline unit suites (`node --test`): the pure loop helpers
(`src/workflow/session-logic.test.js`), the UI state projection
(`src/shared/session-state.test.js`), the `fetch_url` tool
(`src/activity/fetch-url.test.js`), and the browser, email and note tools against
a fake `fetch` (`src/activity/tools/tools.test.js`). `just verify` compiles and links both
deployments against the WIT and checks them against their app policies
(`app.toml`, `test/app.mock.toml`) without a running server. Set `LLM_BASE_URL`
for live verification.
`just test-e2e` ([`scripts/e2e-mock.sh`](scripts/e2e-mock.sh)) starts
`test/deployment.mock.toml` on a throwaway server (non-default ports and
temporary databases, so a dev server can keep running) and drives two turns
through the webhook API, asserting the `fetch_url` tool call succeeded, its
result reached the final answer, and the second turn completed from the stored
history. No outbound network is needed.

## License

MIT (`LICENSE`).
