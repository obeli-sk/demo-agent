// One request to the browser integration at BROWSER_URL (see the Cloud Browser
// docs). Sessions belong to the root execution that created them: the session
// workflow, so every tool call of a chat session can drive the browser it opened.
import { integrationUrl } from "./tool-args.js";

export async function browserRequest(method, path, body, fetchImpl = fetch) {
    const base = integrationUrl("BROWSER_URL", "browser");
    const response = await fetchImpl(`${base}${path}`, {
        method,
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
    });
    const text = await response.text();
    return { status: response.status, text };
}

export function sessionId(args) {
    const id = typeof args.session_id === "string" ? args.session_id.trim() : "";
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw "session_id is required: the id browser_open returned";
    return id;
}

export function httpError(what, { status, text }) {
    return `${what}: HTTP ${status}: ${text.slice(0, 2000)}`;
}
