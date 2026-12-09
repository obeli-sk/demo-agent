// Dummy page served only by deployment.mock.toml: the mock LLM's fetch_url
// target, and the model list the UI reads, so the demo and e2e need no outbound
// network.

export default function handle(request) {
    if (new URL(request.url).pathname === "/models") {
        return Response.json({ object: "list", data: [{ id: "mock", object: "model", display_name: "mock LLM" }] });
    }
    return new Response("<!doctype html><title>demo-agent demo</title><p>Hello from the mock demo page.</p>\n", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
    });
}
