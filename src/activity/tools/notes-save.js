// demo-agent:tools/notes.save: func(args-json: string) -> result<string, string>
//
// Keeps a note in the app's SQL database, shared by all sessions: { text } -> { id }.
// Notes are keyed by their text's digest, so a retry inserts nothing twice.
import { parseArgs, requiredString, sha256Hex } from "../../shared/tool-args.js";
import { query } from "../../shared/hrana.js";

export default async function saveNote(argsJson) {
    const text = requiredString(parseArgs(argsJson), "text");
    if (text.length > 10_000) throw "text is limited to 10000 characters";
    const [row] = await query(
        "INSERT INTO notes (digest, text, created_at) VALUES (:digest, :text, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) " +
            "ON CONFLICT (digest) DO UPDATE SET digest = excluded.digest RETURNING id, created_at",
        { digest: await sha256Hex(text), text },
    );
    return JSON.stringify(row);
}
