// demo-agent:tools/notes.search: func(args-json: string) -> result<string, string>
//
// Reads notes, newest first: { query?, limit? } -> { notes: [{ id, text, created_at }] }.
// `query` matches a substring, case-insensitively for ASCII.
import { parseArgs } from "../../shared/tool-args.js";
import { query } from "../../shared/hrana.js";

export default async function searchNotes(argsJson) {
    const args = parseArgs(argsJson);
    const text = typeof args.query === "string" ? args.query.trim() : "";
    const limit = Number.isInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, 100) : 20;
    const notes = await query(
        "SELECT id, text, created_at FROM notes WHERE :query = '' OR instr(lower(text), lower(:query)) > 0 ORDER BY id DESC LIMIT :limit",
        { query: text, limit },
    );
    return JSON.stringify({ notes });
}
