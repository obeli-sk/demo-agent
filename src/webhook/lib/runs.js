// Run listing (sidebar) and per-run detail assembly: the session list and
// transcripts come from the database, liveness from the executions' statuses.
// A session whose execution Obelisk's retention removed stays readable as
// archived.

import {
    getExecutionLogs,
    getExecutionRecord,
    getExecutionStatuses,
    listUpgradeFailed,
} from "./obelisk-api.js";
import { listSessions, loadTranscript, parseJoinName } from "./transcript.js";
import { SESSION_STATE_LABELS, projectSessionState } from "../../shared/session-state.js";

const LIST_LENGTH = 100;
// Stuck executions counted for the sidebar banner; more shows as "100+".
const UPGRADE_FAILED_LENGTH = 100;

function pickRunState(workflowStatus) {
    if (!workflowStatus) return { status: "finished", result_kind: null, join_name: "", archived: true };
    const ps = workflowStatus.pending_state || null;
    return {
        status: ps?.status || "unknown",
        result_kind: ps?.result_kind ?? null,
        join_name: parseJoinName(ps?.join_set_id),
        archived: false,
    };
}

function projectRun(runState, working, markers) {
    const state = projectSessionState({
        status: runState.archived ? "archived" : runState.status,
        resultKind: runState.result_kind,
        joinName: runState.join_name,
        working,
        markers,
        upgradeFailed: runState.upgrade_failed,
    });
    const [label, cls] = SESSION_STATE_LABELS[state];
    return { state, label, cls };
}

export async function listRuns() {
    const [sessions, upgradeFailed] = await Promise.all([
        listSessions(LIST_LENGTH),
        listUpgradeFailed("", UPGRADE_FAILED_LENGTH),
    ]);
    const statuses = new Map();
    if (sessions.length) {
        for (const item of await getExecutionStatuses(sessions.map((s) => s.id))) {
            statuses.set(item.execution_id, item);
        }
    }
    const stuckIds = new Set(upgradeFailed.map((item) => item.execution_id));
    const runs = sessions.map((session) => {
        const runState = pickRunState(statuses.get(session.id));
        runState.upgrade_failed = stuckIds.has(session.id);
        const working = runState.status === "blocked_by_join_set" && runState.join_name === "user" && session.working;
        return {
            id: session.id,
            created_at: session.created_at,
            ...runState,
            working,
            ...projectRun(runState, session.working, session.markers),
        };
    });
    return {
        runs,
        // Every stuck execution, not only sessions: webhooks and child
        // workflows stall the same way.
        upgrade_failed: {
            count: upgradeFailed.length,
            more: upgradeFailed.length >= UPGRADE_FAILED_LENGTH,
        },
    };
}

export async function detailRun(id) {
    const [status, walk, upgradeFailed] = await Promise.all([
        loadStatus(id),
        loadTranscript(id),
        loadUpgradeFailed(id),
    ]);
    const started = walk.sessionStarted;
    const runState = pickRunState(status);
    runState.upgrade_failed = upgradeFailed;
    const finalResult = runState.status === "finished" && !runState.archived ? await loadFinalResult(id) : null;
    return {
        id,
        ...runState,
        ...projectRun(runState, walk.agentWorking === true, walk.markers),
        created_at: status?.created_at || started?.created_at || "",
        backend: started?.backend || null,
        effort: started?.effort || null,
        api: started?.api || null,
        system_prompt: started?.system_prompt || null,
        transcript: {
            timeline: walk.timeline,
            human_input_events: walk.humanInputEvents,
            session_started: started,
            // An archived session has no execution left to take input.
            input_offer: runState.archived ? null : walk.inputOffer,
            agent_working: walk.agentWorking,
        },
        final_result: finalResult,
    };
}

// The status, or null when the execution does not exist.
async function loadStatus(id) {
    const [status] = await getExecutionStatuses([id]);
    return status ?? null;
}

// The prefix also matches the run's derived executions.
async function loadUpgradeFailed(id) {
    const items = await listUpgradeFailed(id, UPGRADE_FAILED_LENGTH);
    return items.some((item) => item.execution_id === id);
}

async function loadFinalResult(id) {
    try { return await getExecutionRecord(id); }
    catch (e) { return { error: String(e) }; }
}

// Logs are loaded lazily from a separate endpoint because a run can have many
// derived executions (the LLM, tool, and stub children).
export async function loadExecutionTreeLogs(workflowId, startCursor) {
    const logs = [];
    let cursor = startCursor || "";
    let including = false;
    while (true) {
        let page;
        try {
            page = await getExecutionLogs(workflowId, true, cursor, including, 200);
        } catch (_) { break; }
        if (!Array.isArray(page) || page.length === 0) break;
        logs.push(...page);
        const next = page[page.length - 1]?.cursor;
        if (typeof next !== "string" || !next || next === cursor) break;
        cursor = next;
        including = false;
        if (page.length < 200) break;
    }
    return { logs, cursor: startCursor && logs.length === 0 ? startCursor : cursor };
}
