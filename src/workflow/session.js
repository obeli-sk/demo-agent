// demo-agent:workflow/workflow.run-cancellable:
//   func(prompt: string, model: option<string>, effort: option<string>, api: option<string>)
//     -> result<_, string>
// The `-cancellable` suffix is what makes Obelisk allow an operator (the UI's
// Cancel button) to cancel a running session; do not drop it.
//
// The durable agent loop. One persistent execution per session. It:
//   - discovers session config (max steps, tool registry, system prompt) once;
//   - holds only messages pending the next LLM call;
//   - appends each `session-event`, and each accepted LLM exchange, to the
//     app's database (Notifications below): the UI renders the transcript from
//     it and the LLM activity rebuilds the conversation from it;
//   - keeps an always-open user-input offer on a per-turn "user-{turn}" join set,
//     racing it against each LLM completion so a prompt typed mid-turn is queued
//     and an interrupt stops the turn;
//   - ends itself with an error after IDLE_TIMEOUT without user input or an
//     ask_user answer, so abandoned sessions become terminal and retainable;
//   - dispatches each model tool call: the built-in `ask_user` is answered by the
//     `ask-user` stub (human-in-the-loop), every other tool is one of the
//     activities imported in tools.js, called with the tool_use input as JSON.
//
// Pure, host-free helpers live in session-logic.js (unit-tested); this file is
// the host-facing orchestration. WIT record/variant fields cross into JS as
// snake_case (max_steps, system_prompt, turn_index, ...).

import { discover } from "demo-agent:config/config";
import * as obelisk from "obelisk:workflow@1.0.0";
import { completionSubmit } from "demo-agent:llm-obelisk-ext/chat";
import { append } from "demo-agent:db/sessions";
import { askUserSubmit, injectionSubmit } from "demo-agent:stub-obelisk-ext/stub";
import {
    EMPTY_REPLY_NUDGE,
    buildToolsJson,
    elapsedMilliseconds,
    emptyReplyError,
    hasUserVisibleText,
    publishedContentJson,
    interruptedError,
    linkTools,
    llmErrorEvent,
    renderSystemPrompt,
    stepLimitError,
    stepWarningText,
    stepWarningThreshold,
    toolError,
    toolOk,
    toolResultMessageValue,
    userText,
} from "./session-logic.js";
import { TOOL_IMPLS } from "./tools.js";

const PROTOCOL_VERSION = 1;
const IDLE_TIMEOUT = { days: 7 };

class SessionIdle extends Error {
    constructor() { super("session idle timeout: no interaction for 7 days"); }
}

export default function runCancellable(prompt, model, effort, api) {
    try {
        return runInner(prompt ?? "", { model: model ?? "", effort: effort ?? "", api: api ?? "" });
    } catch (e) {
        throw errorMessage(e);
    }
}

// `llm` is the session's {model, effort, api} choice; empty strings mean defaults.
function runInner(prompt, llm) {
    const executionId = obelisk.executionIdCurrent();
    const config = discover(executionId, llm.model, llm.effort);
    if (typeof config?.system_prompt !== "string" || !config.system_prompt) {
        throw "config.discover did not return a system prompt";
    }
    agentLoop(executionId, prompt, llm, config);
}

function errorMessage(e) {
    if (e instanceof obelisk.ChildError) {
        return typeof e.value === "string" ? e.value : (e.message ?? "child execution failed");
    }
    if (typeof e === "string") return e;
    return e?.message ?? String(e);
}

function hostNowMs() {
    return Date.now();
}

// ----- notifications: append session events to the database -----

class Notifications {
    constructor(sessionId) {
        this.sessionId = sessionId;
        this.turnIndex = 0;
        // Positions of the next event and LLM history entry: every row is keyed
        // by its position, so a retried append inserts nothing twice.
        this.seq = 0;
        this.historyIndex = 0;
        // Buffered until flush(): a burst of events published back-to-back
        // lands as one append instead of one activity per event.
        this.pending = [];
        this.pendingHistory = [];
    }

    setTurnIndex(turnIndex) {
        this.turnIndex = turnIndex;
    }

    notify(event) {
        this.pending.push(event);
    }

    // An accepted LLM call: the messages it sent and the assistant reply.
    recordHistory(deltaJson, contentJson) {
        this.pendingHistory.push({ delta_json: deltaJson, content_json: contentJson });
    }

    // The number of accepted LLM calls, once flushed.
    historyLength() {
        return this.historyIndex + this.pendingHistory.length;
    }

    // Append everything buffered in one call. Callers must flush right before
    // any real blocking wait so the transcript is up to date by the time the
    // session goes idle waiting on the outside, and before each LLM call so
    // the activity finds the whole history.
    flush() {
        if (this.pending.length === 0 && this.pendingHistory.length === 0) return;
        const events = this.pending;
        const history = this.pendingHistory;
        this.pending = [];
        this.pendingHistory = [];
        append(this.sessionId, this.seq, events, this.historyIndex, history);
        this.seq += events.length;
        this.historyIndex += history.length;
    }

    humanInputRequested(executionId, question) {
        this.notify({ human_input_requested: { execution_id: executionId, question, turn_index: this.turnIndex } });
    }

    humanInputResolved(executionId) {
        this.notify({ human_input_resolved: { execution_id: executionId, turn_index: this.turnIndex } });
    }

    close() {
        try { this.flush(); } catch (_) { /* best-effort during cleanup */ }
    }
}

// ----- ask_user: the human-in-the-loop tool, backed by the ask-user stub -----

function askUser(question, notifications) {
    const joinSet = obelisk.createJoinSet();
    const executionId = askUserSubmit(joinSet, question);
    const idleDelayId = joinSet.submitDelay(IDLE_TIMEOUT);
    notifications.humanInputRequested(executionId, question);
    notifications.flush();
    let answer;
    try {
        answer = joinSet.joinNext();
    } catch (e) {
        joinSet.close();
        throw `ask-user await failed: ${errorMessage(e)}`;
    }
    if (joinSet.lastId === idleDelayId) {
        joinSet.close();
        throw new SessionIdle();
    }
    if (joinSet.lastId !== executionId) {
        joinSet.close();
        throw `unexpected ask-user response: ${joinSet.lastId}`;
    }
    notifications.humanInputResolved(executionId);
    joinSet.close();
    return typeof answer === "string" ? answer : String(answer);
}

// ----- durable "user" channel: LLM completion raced against injection -----

function openSession(turnIndex, notifications) {
    const joinSet = obelisk.createJoinSet({ name: `user-${turnIndex}` });
    const injectionId = injectionSubmit(joinSet);
    notifications.notify({ input_offered: { execution_id: injectionId, turn_index: turnIndex } });
    return { joinSet, injectionId, turnIndex, idleDelayId: null };
}

function advanceTurn(session, notifications) {
    if (session.joinSet) session.joinSet.close();
    const turnIndex = session.turnIndex + 1;
    session.joinSet = obelisk.createJoinSet({ name: `user-${turnIndex}` });
    session.idleDelayId = null;
    session.injectionId = injectionSubmit(session.joinSet);
    session.turnIndex = turnIndex;
    notifications.notify({ input_offered: { execution_id: session.injectionId, turn_index: turnIndex } });
    return turnIndex;
}

function rearmUserInput(session, notifications) {
    session.injectionId = injectionSubmit(session.joinSet);
    notifications.notify({ input_offered: { execution_id: session.injectionId, turn_index: session.turnIndex } });
}

function publishAgentStatus(notifications, working, turnIndex) {
    notifications.notify({ agent_status: { working, turn_index: turnIndex } });
}

// The idle delay is left pending once input arrives: it is ignored if it fires
// mid-turn and cancelled when advanceTurn closes the turn's join set.
function takeUserEvent(session, notifications) {
    session.idleDelayId = session.joinSet.submitDelay(IDLE_TIMEOUT);
    notifications.flush();
    let event;
    try {
        event = session.joinSet.joinNext();
    } catch (e) {
        throw `session injection failed: ${errorMessage(e)}`;
    }
    if (session.joinSet.lastId === session.idleDelayId) throw new SessionIdle();
    if (session.joinSet.lastId !== session.injectionId) {
        throw `unexpected session response while idle: ${session.joinSet.lastId}`;
    }
    rearmUserInput(session, notifications);
    return event;
}

// Apply one injected input. Returns true when it should trigger an LLM turn (a
// prompt); an interrupt received while idle is a stale click and does nothing.
function applySessionInput(event, turnIndex, notifications, pendingMessages) {
    if (event.prompt) {
        const { id, text } = event.prompt;
        notifications.notify({ user_message: { id, text, turn_index: turnIndex } });
        pendingMessages.push(userText(text));
        return true;
    }
    return false;
}

// One LLM call raced against the user input offer; each injected event lands
// after the request snapshot, so it reaches the model on the following turn.
function callLlmWithUser(session, system, pendingMessages, toolsJson, llm, notifications) {
    let promptQueued = false;
    while (true) {
        notifications.flush();
        const requestMessageCount = pendingMessages.length;
        const deltaJson = JSON.stringify(pendingMessages);
        const startedAt = hostNowMs();
        const completionId = completionSubmit(
            session.joinSet, system, deltaJson, toolsJson, llm.model, llm.effort,
            notifications.sessionId, notifications.historyLength(), llm.api,
        );

        let completion;
        while (true) {
            let value;
            let failed = null;
            notifications.flush();
            try {
                value = session.joinSet.joinNext();
            } catch (e) {
                if (!(e instanceof obelisk.ChildError)) throw e;
                failed = e;
            }
            const completedId = session.joinSet.lastId;
            if (completedId === completionId) {
                if (failed) return { kind: "failed", message: `llm.completion failed: ${errorMessage(failed)}` };
                completion = value;
                break;
            } else if (completedId === session.injectionId) {
                if (failed) throw `session injection failed: ${errorMessage(failed)}`;
                const event = value;
                if (event.interrupt) {
                    // Closing this turn's join set cancels the outstanding
                    // completion immediately; the outer loop opens the next
                    // turn's set after recording the stop.
                    session.joinSet.close();
                    session.joinSet = null;
                    completion = null;
                    break;
                }
                rearmUserInput(session, notifications);
                promptQueued = promptQueued || applySessionInput(event, session.turnIndex, notifications, pendingMessages);
            } else if (completedId === session.idleDelayId) {
                session.idleDelayId = null;
            } else {
                throw `unexpected session response: ${completedId}`;
            }
        }

        if (completion === null) return { kind: "interrupted" };
        if (completion.rate_limited) {
            const seconds = Math.max(1, completion.rate_limited.retry_after_seconds);
            try { obelisk.sleep({ seconds }); } catch { /* cancelled: retry immediately */ }
            continue;
        }
        const reply = completion.reply;
        let content;
        try {
            content = JSON.parse(reply.content_json);
        } catch (e) {
            throw `llm reply content_json is not valid JSON: ${e}`;
        }
        if (!Array.isArray(content)) throw "llm reply content must be a JSON array of blocks";
        return {
            kind: "reply",
            content,
            contentJson: reply.content_json,
            deltaJson,
            durationMilliseconds: elapsedMilliseconds(startedAt, hostNowMs()),
            requestMessageCount,
            promptQueued,
        };
    }
}

// ----- tool dispatch -----

// ask_user is answered inline via the stub; every other tool is the activity
// linked to its FFQN, called with the tool_use input serialized as its single
// argument.
function dispatchTool(call, toolsByName, notifications) {
    if (call.name === "ask_user") {
        const question = typeof call.input?.question === "string" ? call.input.question : "";
        if (!question.trim()) return toolError(call.id, "question is required");
        try {
            return toolOk(call.id, askUser(question, notifications));
        } catch (e) {
            if (e instanceof SessionIdle) throw e;
            return toolError(call.id, typeof e === "string" ? e : String(e?.message ?? e));
        }
    }
    const tool = toolsByName.get(call.name);
    if (!tool) return toolError(call.id, `unknown tool: ${call.name}`);
    try {
        const value = tool.call(JSON.stringify(call.input ?? {}));
        return toolOk(call.id, typeof value === "string" ? value : JSON.stringify(value));
    } catch (e) {
        return toolError(call.id, errorMessage(e));
    }
}

// ----- main loop -----

function agentLoop(sessionId, prompt, llm, config) {
    const maxSteps = config.max_steps;
    const tools = config.tools ?? [];
    const toolsByName = linkTools(tools, TOOL_IMPLS);
    const toolsJson = buildToolsJson(tools);
    const system = renderSystemPrompt(config.system_prompt, tools);

    const notifications = new Notifications(sessionId);
    const pendingMessages = prompt.trim() ? [userText(prompt.trim())] : [];

    notifications.notify({
        session_started: { protocol_version: PROTOCOL_VERSION, prompt, backend: llm.model, effort: llm.effort, api: llm.api, system_prompt: system },
    });

    let turnIndex = 0;
    let emptyReplyNudgedTurn = -1;
    let stepWarnedTurn = -1;
    let shouldCallLlm = pendingMessages.length > 0;
    let agentSteps = 0;
    const session = openSession(turnIndex, notifications);
    publishAgentStatus(notifications, shouldCallLlm, turnIndex);

    try {
        while (true) {
            session.turnIndex = turnIndex;
            notifications.setTurnIndex(turnIndex);

            if (shouldCallLlm && agentSteps >= maxSteps) {
                const error = stepLimitError(turnIndex, maxSteps);
                // A user, not assistant, message: a synthetic assistant turn can
                // poison provider prefix pairing, so the next turn can re-pair.
                pendingMessages.push(userText(error.text));
                notifications.notify({ agent_error: error });
                shouldCallLlm = false;
                publishAgentStatus(notifications, false, turnIndex);
                agentSteps = 0;
                turnIndex = advanceTurn(session, notifications);
                continue;
            }
            if (shouldCallLlm && agentSteps >= stepWarningThreshold(maxSteps) && stepWarnedTurn !== turnIndex) {
                stepWarnedTurn = turnIndex;
                pendingMessages.push(userText(stepWarningText(maxSteps)));
            }

            let turnComplete = false;
            if (!shouldCallLlm) {
                const event = takeUserEvent(session, notifications);
                shouldCallLlm = applySessionInput(event, turnIndex, notifications, pendingMessages);
                if (shouldCallLlm) publishAgentStatus(notifications, true, turnIndex);
                turnComplete = !shouldCallLlm;
            } else {
                publishAgentStatus(notifications, true, turnIndex);
                const outcome = callLlmWithUser(session, system, pendingMessages, toolsJson, llm, notifications);
                if (outcome.kind === "failed") {
                    notifications.notify({ agent_error: llmErrorEvent(turnIndex, outcome.message) });
                    shouldCallLlm = false;
                    agentSteps = 0;
                    publishAgentStatus(notifications, false, turnIndex);
                    turnIndex = advanceTurn(session, notifications);
                    continue;
                }
                if (outcome.kind === "interrupted") {
                    const error = interruptedError(turnIndex);
                    pendingMessages.push(userText(error.text));
                    notifications.notify({ agent_error: error });
                    shouldCallLlm = false;
                    agentSteps = 0;
                    publishAgentStatus(notifications, false, turnIndex);
                    turnIndex = advanceTurn(session, notifications);
                    continue;
                }

                agentSteps += 1;
                const calls = outcome.content
                    .filter((b) => b?.type === "tool_use")
                    .map((b) => ({ id: b.id ?? "", name: b.name ?? "", input: b.input ?? {} }));
                const nudgeEmptyReply = calls.length === 0 && !outcome.promptQueued && !hasUserVisibleText(outcome.content) && emptyReplyNudgedTurn !== turnIndex;
                const assistantCompletesTurn = calls.length === 0 && !outcome.promptQueued && !nudgeEmptyReply;
                notifications.notify({
                    assistant_reply: {
                        content_json: publishedContentJson(outcome.content),
                        turn_index: turnIndex,
                        step: agentSteps,
                        duration_milliseconds: outcome.durationMilliseconds,
                        turn_complete: assistantCompletesTurn,
                    },
                });
                pendingMessages.splice(0, outcome.requestMessageCount);
                notifications.recordHistory(outcome.deltaJson, outcome.contentJson);

                if (calls.length > 0) {
                    const resultBlocks = [];
                    for (const call of calls) {
                        const startedAt = hostNowMs();
                        const block = dispatchTool(call, toolsByName, notifications);
                        const durationMilliseconds = elapsedMilliseconds(startedAt, hostNowMs());
                        notifications.notify({
                            tool_result: {
                                id: call.id,
                                name: call.name,
                                output: block.ok ? { ok: block.result } : { error: block.message },
                                turn_index: turnIndex,
                                step: agentSteps,
                                duration_milliseconds: durationMilliseconds,
                            },
                        });
                        resultBlocks.push(toolResultMessageValue(block));
                    }
                    pendingMessages.unshift({ role: "user", content: resultBlocks });
                    shouldCallLlm = true;
                } else if (nudgeEmptyReply) {
                    emptyReplyNudgedTurn = turnIndex;
                    pendingMessages.unshift(userText(EMPTY_REPLY_NUDGE));
                    shouldCallLlm = true;
                } else {
                    if (!outcome.promptQueued && !hasUserVisibleText(outcome.content)) {
                        notifications.notify({ agent_error: emptyReplyError(turnIndex) });
                    }
                    shouldCallLlm = outcome.promptQueued;
                    agentSteps = 0;
                    turnComplete = assistantCompletesTurn;
                    if (!shouldCallLlm) publishAgentStatus(notifications, false, turnIndex);
                }
            }
            if (turnComplete) turnIndex = advanceTurn(session, notifications);
        }
    } finally {
        if (session.joinSet) session.joinSet.close();
        notifications.close();
    }
}
