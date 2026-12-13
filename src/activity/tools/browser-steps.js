// demo-agent:tools/browser.steps: func(args-json: string) -> result<string, string>
//
// Runs a batch of Playwright-style steps in an open session:
// { session_id, steps: [{op: "goto"|"click"|"fill"|"content"|...}] } -> { results }.
// The service stops at the first failing step; its error is part of the results.
// Long page text is cut so one page does not fill the model's context.
import { parseArgs } from "../../shared/tool-args.js";
import { browserRequest, httpError, sessionId } from "../../shared/browser-api.js";

const MAX_VALUE_CHARS = 20_000;

export default async function browserSteps(argsJson) {
    const args = parseArgs(argsJson);
    const id = sessionId(args);
    if (!Array.isArray(args.steps) || args.steps.length === 0) throw "steps must be a non-empty array";
    const result = await browserRequest("POST", `/v1/sessions/${id}/steps`, { steps: args.steps });
    if (result.status !== 200) throw httpError("browser_steps", result);
    return JSON.stringify(truncate(JSON.parse(result.text)));
}

export function truncate(value) {
    if (typeof value === "string") {
        return value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}\n[truncated ${value.length - MAX_VALUE_CHARS} characters]` : value;
    }
    if (Array.isArray(value)) return value.map(truncate);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, truncate(v)]));
    return value;
}
