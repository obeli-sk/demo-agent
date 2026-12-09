import { test } from "node:test";
import assert from "node:assert/strict";
import { appendStatements } from "./append.js";

test("events and history are keyed by position, idempotently", () => {
    const statements = appendStatements("E_1", 4, [{ "turn-started": { at: 5n } }, { output: "hi" }], 2, [{ delta_json: "[1]", content_json: "[2]" }]);
    assert.equal(statements.length, 4);
    assert.ok(statements.every(([sql]) => sql.startsWith("INSERT OR IGNORE")));
    assert.deepEqual(statements[1][1], { id: "E_1", seq: 4, kind: "turn-started", payload: '{"turn-started":{"at":5}}' });
    assert.deepEqual(statements[2][1].seq, 5);
    assert.deepEqual(statements[3][1], { id: "E_1", idx: 2, delta: "[1]", content: "[2]" });
});

test("a malformed event is rejected", () => {
    assert.throws(() => appendStatements("E_1", 0, [{}], 0, []));
});
