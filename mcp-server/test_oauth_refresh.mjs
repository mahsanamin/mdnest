// MCP OAuth bridge, refresh tokens and invalid-token challenges (issue #174).
// A fake backend hands a refresh token with the SSO token and answers
// /api/auth/sso/refresh; the real mcp-server runs in oauth mode.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

const b64url = (b) => Buffer.from(b).toString("base64url");
const jwt = (sub, expIn) =>
  "header." + b64url(JSON.stringify({ sub, user_id: 7, role: "collaborator", exp: Math.floor(Date.now() / 1000) + expIn })) + ".sig";
const JWT = jwt("alice", 3600);
const JWT2 = jwt("alice-renewed", 3600);
const EXPIRED = jwt("alice-expired", -60);
const REFUSED = jwt("alice-refused", 3600);

const MCP_PORT = 3072;
const BE_PORT = 8298;
const MCP_BASE = `http://127.0.0.1:${MCP_PORT}`;
const BE_BASE = `http://127.0.0.1:${BE_PORT}`;
const CLIENT_REDIRECT = "http://127.0.0.1:9999/callback";

let passed = 0, failed = 0;
const ok = (name, cond, extra = "") => { (cond ? passed++ : failed++); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };

const refreshCalls = [];
const backend = createServer(async (req, res) => {
  const url = new URL(req.url, BE_BASE);
  if (url.pathname === "/api/auth/sso/start") {
    const ro = url.searchParams.get("return_origin");
    const from = url.searchParams.get("from") || "/";
    res.writeHead(302, { Location: `${ro}${from}#sso_token=${encodeURIComponent(JWT)}&sso_refresh=mdnrt_one` });
    res.end();
    return;
  }
  if (url.pathname === "/api/auth/sso/refresh" && req.method === "POST") {
    let body = "";
    for await (const c of req) body += c;
    const rt = JSON.parse(body).refresh_token;
    refreshCalls.push(rt);
    if (rt === "mdnrt_one") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ token: JWT2, refresh_token: "mdnrt_two", expires_in: 43200 }));
    } else if (rt === "mdnrt_down") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "temporarily_unavailable" }));
    } else {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_grant" }));
    }
    return;
  }
  if (url.pathname === "/api/namespaces") {
    const auth = req.headers["authorization"] || "";
    if (auth === `Bearer ${JWT}` || auth === `Bearer ${JWT2}`) { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(["ns1"])); }
    else { res.writeHead(401, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "invalid or expired token" })); }
    return;
  }
  res.writeHead(404); res.end("nope");
});

function getCookie(setCookieHeaders, name) {
  for (const h of setCookieHeaders || []) {
    const m = new RegExp(`(?:^|; )${name}=([^;]*)`).exec(h);
    if (m) return m[1];
  }
  return null;
}

const token = (params) =>
  fetch(`${MCP_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });

const mcp = (bearer, method, params) =>
  fetch(`${MCP_BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
const listNamespaces = (bearer) => mcp(bearer, "tools/call", { name: "list_namespaces", arguments: {} });

async function run() {
  let r = await fetch(`${MCP_BASE}/.well-known/oauth-authorization-server`);
  let j = await r.json();
  ok("metadata advertises the refresh_token grant", j.grant_types_supported?.includes("refresh_token"), JSON.stringify(j.grant_types_supported));

  // Sign-in: the refresh token handed by the backend reaches the client.
  const verifier = b64url(randomBytes(40));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  r = await fetch(`${MCP_BASE}/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(CLIENT_REDIRECT)}&code_challenge=${challenge}&code_challenge_method=S256&state=s`, { redirect: "manual" });
  const tx = getCookie(r.headers.getSetCookie(), "mcp_oauth_tx");
  r = await fetch(r.headers.get("location"), { redirect: "manual" });
  const frag = new URLSearchParams(new URL(r.headers.get("location")).hash.slice(1));
  ok("backend hands a refresh token to the idp-callback", frag.get("sso_refresh") === "mdnrt_one");
  r = await fetch(`${MCP_BASE}/oauth/idp-callback`);
  ok("idp-callback page forwards sso_refresh to /oauth/finish", (await r.text()).includes('h.get("sso_refresh")'));
  r = await fetch(`${MCP_BASE}/oauth/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `mcp_oauth_tx=${tx}` },
    body: JSON.stringify({ token: frag.get("sso_token"), refresh: frag.get("sso_refresh") }),
  });
  const code = new URL((await r.json()).redirect).searchParams.get("code");
  r = await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CLIENT_REDIRECT });
  j = await r.json();
  ok("token response carries the refresh token", r.ok && j.access_token === JWT && j.refresh_token === "mdnrt_one", JSON.stringify(j).slice(0, 120));
  ok("the code does not show the refresh token in clear", !code.includes("mdnrt_one") && !Buffer.from(code.split(".")[1] || "", "base64url").toString().includes("mdnrt_one"));

  // refresh_token grant goes to the backend and returns the rotated pair.
  r = await token({ grant_type: "refresh_token", refresh_token: "mdnrt_one" });
  j = await r.json();
  ok("refresh -> new access token + rotated refresh token", r.ok && j.access_token === JWT2 && j.refresh_token === "mdnrt_two" && j.expires_in === 43200 && j.token_type === "Bearer", JSON.stringify(j).slice(0, 120));
  ok("refresh token passed to the backend as is", refreshCalls[0] === "mdnrt_one");

  r = await token({ grant_type: "refresh_token", refresh_token: "mdnrt_revoked" });
  j = await r.json();
  ok("a refused refresh token -> 400 invalid_grant", r.status === 400 && j.error === "invalid_grant", JSON.stringify(j));

  r = await token({ grant_type: "refresh_token", refresh_token: "mdnrt_down" });
  ok("backend or IdP down -> 503, not invalid_grant", r.status === 503, `got ${r.status}`);
  await r.arrayBuffer();

  r = await token({ grant_type: "refresh_token" });
  ok("refresh without a token -> 400 invalid_request", r.status === 400 && (await r.json()).error === "invalid_request");

  // An expired token gets a real 401 so the client refreshes, not a tool error.
  r = await listNamespaces(EXPIRED);
  const wa = r.headers.get("www-authenticate") || "";
  ok("expired token -> 401 invalid_token", r.status === 401 && wa.includes('error="invalid_token"') && wa.includes("resource_metadata="), `${r.status} ${wa}`);
  await r.arrayBuffer();

  // A token the backend refuses: the call that found out still answers, the
  // next request is challenged.
  r = await listNamespaces(REFUSED);
  const first = await r.text();
  ok("first call with a refused token reports the backend's 401", r.status === 200 && first.includes("401"), `${r.status} ${first.slice(0, 120)}`);
  r = await listNamespaces(REFUSED);
  ok("next request with that token -> 401 invalid_token", r.status === 401 && (r.headers.get("www-authenticate") || "").includes('error="invalid_token"'), `got ${r.status}`);
  await r.arrayBuffer();

  // A good token is not affected.
  r = await listNamespaces(JWT2);
  const good = await r.text();
  ok("a valid token still works", r.status === 200 && good.includes("ns1"), `${r.status} ${good.slice(0, 120)}`);
}

backend.listen(BE_PORT, "127.0.0.1", () => {
  const child = spawn("node", ["index.js"], {
    env: {
      ...process.env,
      MCP_TRANSPORT: "http",
      MCP_HTTP_PORT: String(MCP_PORT),
      MCP_HTTP_HOST: "127.0.0.1",
      MCP_AUTH_MODE: "oauth",
      MCP_PUBLIC_URL: MCP_BASE,
      MCP_OAUTH_SECRET: "test-secret-please-change",
      MCP_SSO_AUTHORIZE_URL: `${BE_BASE}/api/auth/sso/start`,
      MDNEST_URL: BE_BASE,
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
  setTimeout(done, 800);
});
