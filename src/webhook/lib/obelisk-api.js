// Read and follow via REST without child executions; cancel/stub use durable host calls.

import * as control from "demo-agent:tools/control";
import { activityJson } from "./http.js";

const API_BASE = process.env["OBELISK_API_URL"].replace(/\/$/, "");
const OBELISK_API_TOKEN = process.env["OBELISK_API_TOKEN"];
if (!OBELISK_API_TOKEN) throw new Error("OBELISK_API_TOKEN is required");

async function apiGet(label, path, accept = "application/json") {
    let resp;
    try {
        resp = await fetch(`${API_BASE}${path}`, {
            headers: { accept, authorization: `Bearer ${OBELISK_API_TOKEN}` },
        });
    } catch (e) {
        throw new Error(`${label}: ${String(e)}`);
    }
    const text = await resp.text();
    if (!resp.ok) throw new Error(`${label}: HTTP ${resp.status}: ${text}`);
    return text;
}

async function apiPost(label, path, body) {
    let resp;
    try {
        resp = await fetch(`${API_BASE}${path}`, {
            method: "POST",
            headers: {
                accept: "application/json",
                authorization: `Bearer ${OBELISK_API_TOKEN}`,
                "content-type": "application/json",
            },
            body: JSON.stringify(body),
        });
    } catch (e) {
        throw new Error(`${label}: ${String(e)}`);
    }
    const text = await resp.text();
    if (!resp.ok) throw new Error(`${label}: HTTP ${resp.status}: ${text}`);
    return text;
}

async function apiGetJson(label, path) {
    return activityJson(label, await apiGet(label, path));
}

// Unfinished executions, derived ones included, whose auto-upgrade to the
// active deployment failed, newest first.
export async function listUpgradeFailed(executionIdPrefix, length) {
    const params = ["upgrade_failed=true", "show_derived=true", `length=${length}`];
    if (executionIdPrefix) params.push(`execution_id_prefix=${encodeURIComponent(executionIdPrefix)}`);
    return apiGetJson("list-upgrade-failed", `/v1/executions?${params.join("&")}`);
}

// Statuses of up to 200 executions; missing ones are left out.
export async function getExecutionStatuses(ids) {
    return activityJson("get-execution-statuses", await apiPost("get-execution-statuses", "/v1/executions/status/batch", { execution_ids: ids }));
}

export async function getExecutionRecord(id) {
    return apiGetJson(`get-execution-record ${id}`, `/v1/executions/${encodeURIComponent(id)}`);
}

export async function getExecutionLogs(id, showDerived, cursor, includingCursor, length) {
    const params = [
        `show_derived=${showDerived ? "true" : "false"}`,
        "show_logs=true",
        "show_streams=true",
    ];
    if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
    params.push("direction=newer");
    if (includingCursor) params.push("including_cursor=true");
    params.push(`length=${encodeURIComponent(String(length || 200))}`);
    return apiGetJson(`get-logs ${id}`, `/v1/executions/${encodeURIComponent(id)}/logs?${params.join("&")}`);
}

export function cancelObeliskExecution(id) {
    return control.cancelExecution(id);
}

export function stubObeliskExecution(id, result) {
    return control.stubExecution(id, JSON.stringify(result));
}

// Follow streams resolve on headers; the caller reads `body` incrementally.
async function apiStream(label, path, init = {}) {
    let resp;
    try {
        resp = await fetch(`${API_BASE}${path}`, {
            ...init,
            headers: {
                accept: "text/event-stream",
                authorization: `Bearer ${OBELISK_API_TOKEN}`,
                ...(init.headers || {}),
            },
        });
    } catch (e) {
        throw new Error(`${label}: ${String(e)}`);
    }
    if (!resp.ok) throw new Error(`${label}: HTTP ${resp.status}: ${await resp.text()}`);
    return resp;
}

export function followStatuses(ids) {
    return apiStream("follow-statuses", "/v1/executions/status/batch?follow=true", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ execution_ids: ids }),
    });
}
