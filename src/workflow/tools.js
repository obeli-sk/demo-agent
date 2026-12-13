// The tool activities this workflow is linked against, keyed by FFQN.
//
// Tool dispatch goes through a static ES module import per tool, not a
// runtime-selected `dynamic.call`: Obelisk verifies these imports when the
// deployment starts, so a typo or a missing activity fails at deploy time
// instead of mid-turn. TOOLS_JSON still decides which of them the model is
// offered, with what description and schema.
//
// Adding a tool: write the activity, add its `[[activity_js]]` block to the
// deployment, import it here, and register its FFQN in TOOLS_JSON.

import { fetchUrl } from "demo-agent:tools/http";
import { open as browserOpen, steps as browserSteps, close as browserClose } from "demo-agent:tools/browser";
import { send as sendEmail } from "demo-agent:tools/email";
import { save as saveNote, search as searchNotes } from "demo-agent:tools/notes";

export const TOOL_IMPLS = new Map([
    ["demo-agent:tools/http.fetch-url", fetchUrl],
    ["demo-agent:tools/browser.open", browserOpen],
    ["demo-agent:tools/browser.steps", browserSteps],
    ["demo-agent:tools/browser.close", browserClose],
    ["demo-agent:tools/email.send", sendEmail],
    ["demo-agent:tools/notes.save", saveNote],
    ["demo-agent:tools/notes.search", searchNotes],
]);
