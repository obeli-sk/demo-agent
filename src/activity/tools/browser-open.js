// demo-agent:tools/browser.open: func(args-json: string) -> result<string, string>
//
// Starts a headless browser session: { ttl_s?: number } -> { session_id, expires_at }.
// The app may hold one session at a time (app.toml `max_sessions`); a session
// ends at its TTL even if the agent forgets browser_close.
import { parseArgs } from "../../shared/tool-args.js";
import { browserRequest, httpError } from "../../shared/browser-api.js";

const DEFAULT_TTL_S = 600;

export default async function browserOpen(argsJson) {
    const args = parseArgs(argsJson);
    const ttl = Number.isInteger(args.ttl_s) && args.ttl_s > 0 ? args.ttl_s : DEFAULT_TTL_S;
    const result = await browserRequest("POST", "/v1/sessions", { ttl_s: ttl });
    if (result.status !== 201 && result.status !== 200) {
        throw `${httpError("browser_open", result)}. If the limit of open sessions is reached, close the previous session with browser_close.`;
    }
    const { id, expires_at } = JSON.parse(result.text);
    return JSON.stringify({ session_id: id, expires_at });
}
