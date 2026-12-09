// Fold a session's events from the database into the transcript and live UI state.

import { query } from "../../shared/hrana.js";
import {
    emptyMarkers,
    projectLatestWindow,
    scanMarkers,
    sessionEventEndsTurn,
} from "../../shared/session-state.js";
import { createTimeline } from "../../shared/session-timeline.js";

// Events per session the sidebar scans for the working flag and terminal markers.
const LATEST_WINDOW = 50;

export async function loadTranscript(sessionId) {
    const rows = await query(
        "SELECT payload, created_at FROM events WHERE session_id = :id ORDER BY seq",
        { id: sessionId },
    );
    const timeline = createTimeline();
    const markers = emptyMarkers();
    const state = { humanInputEvents: [], sessionStarted: undefined, inputOffer: undefined, agentWorking: undefined };
    for (const row of rows) {
        const value = JSON.parse(row.payload);
        timeline.apply(value, row.created_at);
        scanMarkers(markers, value);
        applyLiveState(state, value, row.created_at);
    }
    return { ...state, timeline: timeline.finish(), markers };
}

// The newest sessions with the working flag and terminal markers of each,
// from the latest window of its events.
export async function listSessions(limit) {
    const rows = await query(
        `WITH recent AS (SELECT id, created_at FROM sessions ORDER BY created_at DESC, id DESC LIMIT :limit)
        SELECT recent.id, recent.created_at, latest.payload FROM recent
        LEFT JOIN (
            SELECT e.session_id, e.seq, e.payload,
                row_number() OVER (PARTITION BY e.session_id ORDER BY e.seq DESC) AS n
            FROM events e JOIN recent r ON e.session_id = r.id
        ) latest ON latest.session_id = recent.id AND latest.n <= :window
        ORDER BY recent.created_at DESC, recent.id DESC, latest.seq`,
        { limit, window: LATEST_WINDOW },
    );
    const sessions = new Map();
    for (const row of rows) {
        if (!sessions.has(row.id)) sessions.set(row.id, { id: row.id, created_at: row.created_at, events: [] });
        if (row.payload !== null) sessions.get(row.id).events.push(JSON.parse(row.payload));
    }
    return [...sessions.values()].map(({ id, created_at, events }) => {
        const scan = projectLatestWindow(events);
        return { id, created_at, working: scan.working === true, markers: scan.markers };
    });
}

// Non-timeline facts: session header, current input offer, working flag, ask_user gates.
function applyLiveState(target, event, createdAt) {
    if (!event || typeof event !== "object") return;
    if (sessionEventEndsTurn(event)) target.inputOffer = null;
    if (event.session_started) {
        const started = event.session_started;
        target.sessionStarted = {
            protocol_version: started.protocol_version,
            prompt: typeof started.prompt === "string" ? started.prompt : "",
            backend: typeof started.backend === "string" ? started.backend : "",
            effort: typeof started.effort === "string" ? started.effort : "",
            api: typeof started.api === "string" ? started.api : "",
            system_prompt: typeof started.system_prompt === "string" ? started.system_prompt : "",
            created_at: createdAt,
        };
    } else if (event.input_offered) {
        const offer = event.input_offered;
        target.inputOffer = {
            id: typeof offer.execution_id === "string" ? offer.execution_id : "",
            turn_index: Number.isInteger(offer.turn_index) ? offer.turn_index : null,
        };
    } else if (event.agent_status) {
        target.agentWorking = event.agent_status.working === true;
    } else if (event.human_input_requested) {
        const requested = event.human_input_requested;
        target.humanInputEvents.push({
            kind: "requested",
            id: typeof requested.execution_id === "string" ? requested.execution_id : "",
            question: typeof requested.question === "string" ? requested.question : "",
            turn_index: Number.isInteger(requested.turn_index) ? requested.turn_index : null,
        });
    } else if (event.human_input_resolved) {
        const resolved = event.human_input_resolved;
        target.humanInputEvents.push({
            kind: "resolved",
            id: typeof resolved.execution_id === "string" ? resolved.execution_id : "",
            turn_index: Number.isInteger(resolved.turn_index) ? resolved.turn_index : null,
        });
    }
}

export function parseJoinName(joinSetId) {
    // One-off join sets use "o:<ordinal>-<name>"; named join sets use "n:<name>".
    if (typeof joinSetId !== "string") return "";
    const name = rawJoinName(joinSetId);
    return /^user-\d+$/.test(name) ? "user" : name;
}

function rawJoinName(joinSetId) {
    if (typeof joinSetId !== "string") return "";
    if (joinSetId.startsWith("n:")) return joinSetId.substring(2);
    const dash = joinSetId.indexOf("-");
    return dash === -1 ? "" : joinSetId.substring(dash + 1);
}
