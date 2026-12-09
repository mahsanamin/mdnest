// MCP comment tools against a fake backend: list_comments groups replies under
// their thread and hides resolved threads unless asked, add_comment anchors a
// quote where it is in the note, and the backend's refusals reach the agent.
import { spawn } from "node:child_process";
import { createServer } from "node:http";

const BACKEND_PORT = 8298;
const MCP_PORT = 3197;
const MCP_BASE = `http://127.0.0.1:${MCP_PORT}`;
const TOKEN = "mdnest_static_test_token";

let passed = 0, failed = 0;
const ok = (name, cond, extra = "") => { (cond ? passed++ : failed++); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };

const NOTE = "# Plan\n\nShip the release on Friday.\n";
let comments = [
  { id: "c_root1", parentId: "", author: "alice", authorId: 1, anchorText: "Friday", rangeStart: 30, rangeEnd: 36, body: "Too early?", createdAt: "2026-12-01T10:00:00Z", resolved: false },
  { id: "c_reply1", parentId: "c_root1", author: "bob", authorId: 2, anchorText: "Friday", rangeStart: 30, rangeEnd: 36, body: "Fine by me", createdAt: "2026-12-01T11:00:00Z", resolved: false, editedAt: "2026-12-01T11:05:00Z" },
  { id: "c_done", parentId: "", author: "bob", authorId: 2, anchorText: "", rangeStart: 0, rangeEnd: 0, body: "Old topic", createdAt: "2026-11-01T10:00:00Z", resolved: true },
  { id: "c_orphan", parentId: "c_gone", author: "bob", authorId: 2, body: "reply to a deleted thread", createdAt: "2026-11-02T10:00:00Z", resolved: false },
];
const requests = [];
const readBody = (req) => new Promise((resolve) => { let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => resolve(b)); });

const backend = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const json = (code, data) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
  if (req.method === "GET" && url.pathname === "/api/config") return json(200, { authMode: "multi", liveCollab: true });
  if (req.method === "GET" && url.pathname === "/api/note") { res.writeHead(200, { "Content-Type": "text/markdown" }); return res.end(NOTE); }
  if (url.pathname !== "/api/comments") return json(404, {});
  const body = req.method === "GET" || req.method === "DELETE" ? null : JSON.parse(await readBody(req));
  requests.push({ method: req.method, id: url.searchParams.get("id"), ns: url.searchParams.get("ns"), path: url.searchParams.get("path"), body });
  if (req.method === "GET") return json(200, comments);
  if (req.method === "POST") {
    const c = { id: `c_new${requests.length}`, parentId: body.parentId || "", author: "agent-user", authorId: 9, createdAt: "2026-12-09T09:00:00Z", resolved: false, ...body };
    comments.push(c);
    return json(201, c);
  }
  if (req.method === "PATCH" && url.searchParams.get("id") === "c_root1" && body.body) return json(403, { error: "only the author can edit this comment" });
  return json(200, { status: "ok" });
});

let id = 0;
async function rpc(method, params) {
  const r = await fetch(`${MCP_BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  const text = await r.text();
  const jsonStr = text.includes("data:") ? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1) : text;
  return JSON.parse(jsonStr).result;
}
const call = async (name, args) => {
  const r = await rpc("tools/call", { name, arguments: args });
  return { isError: !!r?.isError, text: (r?.content || []).map((c) => c.text).join("\n") };
};
const last = () => requests.at(-1);

async function run() {
  const tools = (await rpc("tools/list", {})).tools.map((t) => t.name);
  ok("comment tools are offered with live collab", ["list_comments", "add_comment", "edit_comment", "resolve_comment", "delete_comment"].every((n) => tools.includes(n)));

  const listed = await call("list_comments", { namespace: "team", path: "plan.md" });
  const data = JSON.parse(listed.text);
  ok("open threads only by default", data.threads.length === 1 && data.threads[0].id === "c_root1" && data.resolvedHidden === 1, listed.text);
  ok("replies sit under their thread", data.threads[0].replies.length === 1 && data.threads[0].replies[0].id === "c_reply1" && data.threads[0].replies[0].editedAt);
  ok("a thread carries its quote", data.threads[0].quote === "Friday" && !("rangeStart" in data.threads[0]));
  ok("the request names the note", last().ns === "team" && last().path === "plan.md");
  const all = JSON.parse((await call("list_comments", { namespace: "team", path: "plan.md", includeResolved: true })).text);
  ok("includeResolved shows resolved threads", all.threads.length === 2 && all.threads[1].resolved === true && !all.resolvedHidden);
  ok("a reply to a deleted thread is not shown", !JSON.stringify(all).includes("c_orphan"));

  const added = await call("add_comment", { namespace: "team", path: "plan.md", body: "Which Friday?", quote: "on Friday" });
  ok("a quote is anchored where it is in the note", !added.isError && last().method === "POST" && last().body.anchorText === "on Friday" && last().body.rangeStart === NOTE.indexOf("on Friday") && last().body.rangeEnd === NOTE.indexOf("on Friday") + 9, JSON.stringify(last().body));
  ok("the created comment is returned", added.text.includes('"id"') && !added.text.includes("Warning"));

  const missing = await call("add_comment", { namespace: "team", path: "plan.md", body: "x", quote: "**Friday**" });
  ok("a quote not in the note is saved with a warning", !missing.isError && /Warning: the quote is not in the note/.test(missing.text) && last().body.rangeStart === 0);

  await call("add_comment", { namespace: "team", path: "plan.md", body: "General remark" });
  ok("no quote: a comment on the whole note", !("anchorText" in last().body) && last().body.body === "General remark");

  await call("add_comment", { namespace: "team", path: "plan.md", body: "Agreed", replyTo: "c_reply1", quote: "ignored" });
  ok("replyTo posts in the thread", last().body.parentId === "c_reply1" && !("anchorText" in last().body));

  const refused = await call("edit_comment", { namespace: "team", path: "plan.md", id: "c_root1", body: "rewrite" });
  ok("the backend's refusal reaches the agent", refused.isError && /403/.test(refused.text) && /only the author/.test(refused.text), refused.text);

  const edited = await call("edit_comment", { namespace: "team", path: "plan.md", id: "c_new3", body: "Which Friday, the 12th?" });
  ok("edit_comment sends the new text", !edited.isError && last().method === "PATCH" && last().id === "c_new3" && last().body.body === "Which Friday, the 12th?");

  await call("resolve_comment", { namespace: "team", path: "plan.md", id: "c_root1" });
  ok("resolve_comment resolves by default", last().method === "PATCH" && last().body.resolved === true);
  const reopened = await call("resolve_comment", { namespace: "team", path: "plan.md", id: "c_root1", resolved: false });
  ok("resolved:false reopens", last().body.resolved === false && /reopened/.test(reopened.text));

  const del = await call("delete_comment", { namespace: "team", path: "plan.md", id: "c_done" });
  ok("delete_comment deletes by id", !del.isError && last().method === "DELETE" && last().id === "c_done");
}

backend.listen(BACKEND_PORT, "127.0.0.1", () => {
  const child = spawn("node", ["index.js"], {
    env: {
      ...process.env,
      MCP_TRANSPORT: "http",
      MCP_HTTP_PORT: String(MCP_PORT),
      MCP_HTTP_HOST: "127.0.0.1",
      MCP_AUTH_MODE: "bearer",
      MDNEST_TOKEN: TOKEN,
      MDNEST_URL: `http://127.0.0.1:${BACKEND_PORT}`,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const done = async () => {
    try { await run(); } catch (e) { console.log("FAIL  harness error ->", e.message); failed++; }
    child.kill("SIGKILL");
    backend.close();
    console.log(`\n${failed === 0 ? "ALL PASS" : "FAILURES"}: ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  };
  setTimeout(done, 900);
});
