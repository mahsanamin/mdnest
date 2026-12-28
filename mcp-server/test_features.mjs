// Smoke test for MCP feature-gating. Stands up a fake mdnest backend whose
// GET /api/config enables the task board and Excalidraw but NOT Marp, then
// asserts tools/list advertises the task + drawing tools and hides the Marp
// ones — i.e. the MCP surface mirrors what the backend has enabled.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

const BACKEND_PORT = 8291;
const MCP_PORT = 3190;
const MCP_BASE = `http://127.0.0.1:${MCP_PORT}`;
const TOKEN = "mdnest_static_test_token";

let passed = 0, failed = 0;
const ok = (name, cond, extra = "") => { (cond ? passed++ : failed++); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };

// Fake backend: only /api/config is needed (tools/list never calls the backend).
let config = { authMode: "single", taskBoard: true, excalidraw: true }; // marp intentionally absent
let down = false;
const backend = createServer((req, res) => {
  if (down) { res.writeHead(502); res.end(); return; }
  if (req.method === "GET" && req.url.startsWith("/api/config")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(config));
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end("{}");
});

const rpc = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
async function toolNames() {
  const r = await fetch(`${MCP_BASE}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${TOKEN}`,
    },
    body: rpc,
  });
  const text = await r.text();
  // The streamable-HTTP response may be a raw JSON body or an SSE frame.
  const jsonStr = text.includes("data:") ? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1) : text;
  let names = [];
  try {
    names = (JSON.parse(jsonStr).result?.tools || []).map((t) => t.name);
  } catch {
    names = null;
  }
  return { status: r.status, names, text };
}

async function run() {
  const { status, names, text } = await toolNames();
  ok("tools/list -> 200", status === 200, `status=${status}`);
  if (!names) { ok("parse tools/list", false, text.slice(0, 120)); return; }
  const has = (n) => names.includes(n);
  // Always-on note tools.
  ok("core note tool present", has("list_namespaces"));
  // Gated ON in the fake config.
  ok("task tools present (taskBoard on)", has("list_tasks") && has("delete_task") && has("search_tasks"));
  ok("excalidraw tool present (excalidraw on)", has("create_excalidraw"));
  // Gated OFF (marp absent from config).
  // Gated OFF (chat absent from config): no chat tools offered against a
  // backend whose /api/chat* routes would 404.
  ok("chat tools hidden (chat off)", !names.some((n) => n.endsWith("_chat") || n === "list_chats"), names.filter((n) => n.includes("chat")).join(",") || "none");
  ok("pages tools hidden (pages off)", !has("publish_page") && !has("list_pages") && !has("read_page"));
  // Gated OFF (liveCollab absent): /api/comments is not registered.
  ok("comment tools hidden (live collab off)", !names.some((n) => n.endsWith("_comment") || n === "list_comments"), names.filter((n) => n.includes("comment")).join(",") || "none");
  ok("marp tools hidden (marp off)", !has("create_marp") && !has("add_marp_slide") && !has("list_marp_themes"), names.filter((n) => n.includes("marp")).join(",") || "none");
  // server_features is always on and reports the backend's settings, so an
  // agent can decide (for example: pages off, so write a Markdown note).
  ok("server_features present", has("server_features"));
  const call = await fetch(`${MCP_BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "server_features", arguments: {} } }),
  });
  const ct = await call.text();
  const body = ct.includes("data:") ? ct.slice(ct.indexOf("{"), ct.lastIndexOf("}") + 1) : ct;
  let f = null;
  try { f = JSON.parse(JSON.parse(body).result.content[0].text); } catch {}
  ok("server_features reports the config", f && f.pages === false && f.pages_scripts === false && f.task_board === true && f.excalidraw === true && f.marp === false && f.chat === false, JSON.stringify(f));
}

// A superadmin can switch a feature while the MCP server runs. The network
// server follows on the next request, and a stdio server tells its client.
async function runSwitches() {
  const settle = () => new Promise((r) => setTimeout(r, 300));
  const client = new Client({ name: "test", version: "1" }, { capabilities: {} });
  let changed = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { changed++; });
  await client.connect(new StdioClientTransport({
    command: "node", args: ["index.js"], stderr: "inherit",
    env: { ...process.env, MDNEST_TOKEN: TOKEN, MDNEST_URL: `http://127.0.0.1:${BACKEND_PORT}`, MDNEST_FEATURES_EVERY_MS: "100" },
  }));
  const stdio = async () => (await client.listTools()).tools.map((t) => t.name);
  const both = async () => [await stdio(), (await toolNames()).names];
  try {
    let lists = await both();
    ok("before: board tools, no chat tools", lists.every((l) => l.includes("list_tasks") && !l.includes("post_chat")));
    ok("both transports offer the same tools", JSON.stringify(lists[0].sort()) === JSON.stringify(lists[1].sort()));
    ok("chat prompt hidden while chat is off", (await client.listPrompts().catch(() => ({ prompts: [] }))).prompts.length === 0);

    config = { authMode: "single", chat: true, excalidraw: true };
    await settle();
    lists = await both();
    ok("chat switched on: its tools appear", lists.every((l) => l.includes("post_chat")));
    ok("board switched off: its tools go away", lists.every((l) => !l.includes("list_tasks")));
    ok("the stdio client is told", changed > 0, `${changed} notifications`);

    down = true;
    await settle();
    lists = await both();
    ok("an outage changes nothing", lists.every((l) => l.includes("post_chat") && !l.includes("list_tasks") && !l.includes("create_marp")));
    down = false;
  } finally { await client.close(); }
}

// --- orchestrate ----------------------------------------------------------
backend.listen(BACKEND_PORT, "127.0.0.1", () => {
  const child = spawn("node", ["index.js"], {
    env: {
      ...process.env,
      MDNEST_FEATURES_EVERY_MS: "100",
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
    try { await run(); await runSwitches(); } catch (e) { console.log("FAIL  harness error ->", e.message); failed++; }
    child.kill("SIGKILL");
    backend.close();
    console.log(`\n${failed === 0 ? "ALL PASS" : "FAILURES"}: ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  };
  // give the server a moment to bind + read /api/config
  setTimeout(done, 900);
});
