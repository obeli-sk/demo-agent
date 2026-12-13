import { test } from "node:test";
import assert from "node:assert/strict";
import browserOpen from "./browser-open.js";
import browserSteps, { truncate } from "./browser-steps.js";
import browserClose from "./browser-close.js";
import sendEmail from "./send-email.js";
import saveNote from "./notes-save.js";
import searchNotes from "./notes-search.js";

// Runs `run` with `fetch` answering from `answer(url, init)` and the given env; returns the requests.
async function withFetch(env, answer, run) {
    const original = globalThis.fetch;
    const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    const requests = [];
    globalThis.fetch = async (url, init = {}) => {
        requests.push({ url, ...init, body: init.body === undefined ? undefined : JSON.parse(init.body) });
        const [status, body] = answer(url, init);
        return { status, ok: status >= 200 && status < 300, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
    };
    Object.assign(process.env, env);
    try {
        await run();
    } finally {
        globalThis.fetch = original;
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
    return requests;
}

const BROWSER = { BROWSER_URL: "http://browser.test/" };

test("browser_open starts a session with the default TTL", async () => {
    const requests = await withFetch(BROWSER, () => [201, { id: "s1", expires_at: "2026-12-13T09:00:00Z" }], async () => {
        assert.deepEqual(JSON.parse(await browserOpen("{}")), { session_id: "s1", expires_at: "2026-12-13T09:00:00Z" });
    });
    assert.equal(requests[0].url, "http://browser.test/v1/sessions");
    assert.deepEqual(requests[0].body, { ttl_s: 600 });
});

test("browser_open explains a full session slot", async () => {
    await withFetch(BROWSER, () => [429, "max_sessions reached"], async () => {
        await assert.rejects(browserOpen("{}"), /HTTP 429.*browser_close/);
    });
});

test("browser tools report a missing integration", async () => {
    await withFetch({ BROWSER_URL: "http://browser-disabled.invalid" }, () => assert.fail("no request"), async () => {
        await assert.rejects(browserOpen("{}"), /browser integration is not available/);
    });
});

test("browser_steps posts the batch and cuts long page text", async () => {
    const page = "x".repeat(25_000);
    const requests = await withFetch(BROWSER, () => [200, { results: [{ ok: true }, { value: page }] }], async () => {
        const out = JSON.parse(await browserSteps(JSON.stringify({ session_id: "s1", steps: [{ op: "goto", url: "https://obeli.sk" }, { op: "content", format: "markdown" }] })));
        assert.match(out.results[1].value, /\[truncated 5000 characters\]$/);
    });
    assert.equal(requests[0].url, "http://browser.test/v1/sessions/s1/steps");
    assert.equal(requests[0].body.steps.length, 2);
    await assert.rejects(browserSteps(JSON.stringify({ session_id: "../x", steps: [{ op: "goto" }] })), /session_id is required/);
    await assert.rejects(browserSteps(JSON.stringify({ session_id: "s1", steps: [] })), /non-empty/);
    assert.deepEqual(truncate({ a: [1, "b"] }), { a: [1, "b"] });
});

test("browser_close treats a gone session as closed", async () => {
    const requests = await withFetch(BROWSER, () => [404, "not found"], async () => {
        assert.deepEqual(JSON.parse(await browserClose(JSON.stringify({ session_id: "s1" }))), { closed: "s1", already: true });
    });
    assert.equal(requests[0].method, "DELETE");
});

test("send_email posts subject and text with a digest idempotency key", async () => {
    const message = JSON.stringify({ subject: "Hi", text: "Body" });
    const requests = await withFetch({ EMAIL_URL: "http://email.test" }, () => [200, { id: "e1" }], async () => {
        assert.deepEqual(JSON.parse(await sendEmail(message)), { sent: "Hi" });
        await sendEmail(message);
    });
    assert.equal(requests[0].url, "http://email.test/emails");
    assert.deepEqual(requests[0].body, { subject: "Hi", text: "Body" });
    assert.match(requests[0].headers["idempotency-key"], /^demo-agent-[0-9a-f]{64}$/);
    assert.equal(requests[0].headers["idempotency-key"], requests[1].headers["idempotency-key"]);
    await assert.rejects(sendEmail(JSON.stringify({ subject: "Hi" })), /text is required/);
});

// One Hrana batch result with the given columns and rows.
function hrana(cols, rows) {
    const value = (v) => (typeof v === "number" ? { type: "integer", value: String(v) } : { type: "text", value: v });
    return { results: [{ type: "ok", response: { type: "batch", result: { step_results: [{ cols: cols.map((name) => ({ name })), rows: rows.map((r) => r.map(value)) }], step_errors: [null] } } }, { type: "ok" }] };
}

test("save_note inserts by digest and returns the row", async () => {
    const requests = await withFetch({ DATABASE_URL: "http://db.test" }, () => [200, hrana(["id", "created_at"], [[3, "2026-12-13T08:00:00.000Z"]])], async () => {
        assert.deepEqual(JSON.parse(await saveNote(JSON.stringify({ text: "likes tea" }))), { id: 3, created_at: "2026-12-13T08:00:00.000Z" });
    });
    const stmt = requests[0].body.requests[0].batch.steps[0].stmt;
    assert.match(stmt.sql, /ON CONFLICT \(digest\)/);
    assert.deepEqual(stmt.named_args.map((a) => a.name), ["digest", "text"]);
});

test("search_notes filters by query and caps the limit", async () => {
    const requests = await withFetch({ DATABASE_URL: "http://db.test" }, () => [200, hrana(["id", "text", "created_at"], [[1, "likes tea", "t"]])], async () => {
        assert.deepEqual(JSON.parse(await searchNotes(JSON.stringify({ query: "TEA", limit: 500 }))), { notes: [{ id: 1, text: "likes tea", created_at: "t" }] });
    });
    const args = Object.fromEntries(requests[0].body.requests[0].batch.steps[0].stmt.named_args.map((a) => [a.name, a.value.value]));
    assert.deepEqual(args, { query: "TEA", limit: "100" });
});
