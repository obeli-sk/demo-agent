// demo-agent:tools/email.send: func(args-json: string) -> result<string, string>
//
// Emails the app's owner through the email integration: { subject, text } -> { sent }.
// The cloud sets the sender and the recipient, so the agent cannot mail anyone else.
// The Idempotency-Key is the message's digest: a retried activity, or the same
// message sent twice within a day, is delivered once.
import { integrationUrl, parseArgs, requiredString, sha256Hex } from "../../shared/tool-args.js";

export default async function sendEmail(argsJson) {
    const args = parseArgs(argsJson);
    const subject = requiredString(args, "subject");
    const text = requiredString(args, "text");
    const base = integrationUrl("EMAIL_URL", "email");
    const key = await sha256Hex(JSON.stringify([subject, text]));
    const response = await fetch(`${base}/emails`, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json", "idempotency-key": `demo-agent-${key}` },
        body: JSON.stringify({ subject, text }),
    });
    const body = await response.text();
    if (response.status < 200 || response.status >= 300) throw `send_email: HTTP ${response.status}: ${body.slice(0, 2000)}`;
    return JSON.stringify({ sent: subject });
}
