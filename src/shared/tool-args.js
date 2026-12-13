// Parses a tool's `args-json`: the model's tool_use input, which the workflow
// hands over verbatim. Throws a message the model can act on.
export function parseArgs(argsJson) {
    let args;
    try {
        args = JSON.parse(argsJson || "{}");
    } catch (e) {
        throw `args must be valid JSON: ${e?.message ?? e}`;
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) throw "args must be a JSON object";
    return args;
}

export function requiredString(args, name) {
    const value = typeof args[name] === "string" ? args[name].trim() : "";
    if (!value) throw `${name} is required`;
    return value;
}

// The integration's base URL from the environment, or a message naming what to configure.
export function integrationUrl(env, integration) {
    const value = process.env[env]?.trim();
    if (!value || value.endsWith(".invalid")) {
        throw `the ${integration} integration is not available here: ${env} is not set`;
    }
    return value.replace(/\/+$/, "");
}

// Lowercase hex SHA-256 of a string.
export async function sha256Hex(text) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
