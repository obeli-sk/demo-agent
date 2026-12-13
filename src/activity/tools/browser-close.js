// demo-agent:tools/browser.close: func(args-json: string) -> result<string, string>
//
// Ends a session and frees its slot: { session_id } -> { closed }. A session
// that is already gone (closed, or past its TTL) counts as closed, so a retry
// after a lost response succeeds.
import { parseArgs } from "../../shared/tool-args.js";
import { browserRequest, httpError, sessionId } from "../../shared/browser-api.js";

export default async function browserClose(argsJson) {
    const id = sessionId(parseArgs(argsJson));
    const result = await browserRequest("DELETE", `/v1/sessions/${id}`);
    if (result.status === 404) return JSON.stringify({ closed: id, already: true });
    if (result.status < 200 || result.status >= 300) throw httpError("browser_close", result);
    return JSON.stringify({ closed: id });
}
