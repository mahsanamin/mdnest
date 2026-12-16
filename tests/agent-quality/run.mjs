// Scores workspace agents on a fixed question set. It calls a REAL model, so it
// is not part of check.sh or CI. See README.md in this folder.
//
//   node tests/agent-quality/run.mjs --mode login --runs 3 --out before-login.json
//   node tests/agent-quality/run.mjs --mode openrouter --runs 2 --max-calls 60
//
// It starts its own single-mode server in Docker on a free loopback port, with
// a fresh copy of the sample notes, and removes both at the end.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm, utimes, readdir, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const here = import.meta.dirname, root = resolve(here, '../..');
const option = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i < 0 ? fallback : process.argv[i + 1]; };
const mode = option('mode', ''), runs = Number(option('runs', 3)), out = option('out', ''), only = option('only', '');
const model = option('model', ''), maxCalls = Number(option('max-calls', 60)), cli = resolve(option('cli', join(root, 'mdnest')));
const fail = (text) => { console.error(text); process.exit(2); };
if (!['login', 'openrouter'].includes(mode) && !option('rescore', '')) fail('Use --mode login or --mode openrouter');
if (mode === 'login' && !process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) fail('Login mode needs CLAUDE_CODE_OAUTH_TOKEN (or ANTHROPIC_API_KEY) in this shell.');
// The provider key stays in its file: only the path is passed to Docker.
const provider = { key: process.env.QUALITY_OPENROUTER_KEY_FILE, base: process.env.QUALITY_OPENROUTER_BASE_URL, model };
if (mode === 'openrouter' && !(provider.key && provider.base && provider.model)) fail('OpenRouter mode needs QUALITY_OPENROUTER_KEY_FILE, QUALITY_OPENROUTER_BASE_URL and --model.');

const set = JSON.parse(await readFile(join(here, 'questions.json'), 'utf8'));
const questions = set.questions.filter((q) => !only || only.split(',').includes(q.id));
if (option('rescore', '')) {
  // Grade saved answers again, for example after a change to the questions.
  const saved = JSON.parse(await readFile(option('rescore', ''), 'utf8')), again = {};
  for (const q of questions) again[q.id] = (saved.results[q.id] || []).map((r) => r.failed ? r : { ...r, ...score(q, r.answer) });
  report(again, saved.mode, saved.model); process.exit();
}
const image = option('image', '') || (() => {
  const tag = 'mdnest-agent-quality:' + spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim() + '-' + process.pid;
  console.error('Building the backend image...');
  if (spawnSync('docker', ['build', '-q', '--label', 'mdnest.e2e=1', '-t', tag, join(root, 'backend')], { stdio: ['ignore', 'ignore', 'inherit'] }).status !== 0) fail('The backend image did not build.');
  return tag;
})();

// Notes live under the repo because Docker may not share the system temp folder.
const notes = await mkdtemp(join(root, `.e2e-notes.${process.pid}.`)), home = await mkdtemp(join(tmpdir(), 'mdnest-agent-quality-'));
const name = 'mdnest-agent-quality-' + process.pid;
let runner, stopped = false;
async function cleanup() {
  if (stopped) return; stopped = true;
  if (runner) { runner.kill('SIGTERM'); await new Promise((r) => { runner.once('close', r); setTimeout(r, 8000); }); }
  spawnSync('docker', ['rm', '-f', '-v', name], { stdio: 'ignore' });
  await rm(notes, { recursive: true, force: true }); await rm(home, { recursive: true, force: true });
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => cleanup().then(() => process.exit(130)));

// Plain filler with no answer in it: the sample stays small in git, but the
// agent still meets long notes and a folder with many unrelated ones.
const topics = ['parcel search', 'invoice layout', 'carrier contracts', 'warehouse scanners', 'support replies', 'address checks', 'customs texts', 'tracking page'];
const filler = (n, seed = 0) => Array.from({ length: n }, (_, i) => `${i % 8 === 0 ? `\n## Part ${seed + i / 8 + 1}\n\n` : ''}The group reviewed ${topics[(i * 3 + seed) % topics.length]} and kept the current way of working for ${topics[(i * 5 + seed + 1) % topics.length]}. Nobody asked for a change in step ${i + 1}.`).join('\n');
async function prepare() {
  const ws = join(notes, 'quality'); await cp(join(here, 'sample'), ws, { recursive: true });
  await mkdir(join(ws, 'Product/Weekly')); await mkdir(join(ws, 'Agents')); await mkdir(join(ws, 'Chats'));
  for (let week = 1; week <= 40; week++) await writeFile(join(ws, `Product/Weekly/2026-W${String(week).padStart(2, '0')}.md`), `# Week ${week}\n${filler(12, week)}\n`);
  // Chats in a knowledge folder that repeat the words people ask with, but never the answer.
  await mkdir(join(ws, 'Ops/Rooms'));
  for (let room = 1; room <= 8; room++) await writeFile(join(ws, `Ops/Rooms/daily-${room}.md`), '---\nmdnest-chat: true\n---\n' + Array.from({ length: 12 }, (_, i) => `\n#### Sam · 2026-0${room}-1${i % 10}T09:00:00Z\n<!-- mdnest:msg id="m_${room}${String(i).padStart(3, '0')}" type="" reply_to="" meta="null" -->\n\nDoes anyone know about Kestrel, the gateway, the restore drill, refunds or certificates? Someone should write down who owns what.\n`).join(''));
  await writeFile(join(ws, 'Agents/Guide.md'), `---\nmdnest-agent: true\nhandle: Guide\ntitle: Guide\nmascot: owl\nmode: ${mode}\ncli: claude\nmodel: ${model}\nknowledge: ${set.agentFolders.join(' // ')}\ncan-write: false\n---\n\n## Prompt\n\nYou help the team find answers in its notes.\n\n## Memory\n\n`);
  let age = 30;
  for (const file of (await readdir(ws, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort()) {
    const text = await readFile(file, 'utf8');
    if (text.includes('{{FILL')) await writeFile(file, text.replace(/\{\{FILL (\d+)\}\}/g, (_, n) => filler(Number(n), Number(n) % 7)));
    const fresh = set.updatedNow.some((p) => file.endsWith('/' + p));
    const when = new Date(Date.now() - (fresh ? 3600e3 : (age += 3) * 86400e3)); await utimes(file, when, when);
  }
  spawnSync('chmod', ['-R', 'a+rwX', notes]);
}
const password = randomBytes(12).toString('hex');
let base = '', token = '';
async function api(method, route, query = {}, body) {
  const res = await fetch(`${base}/api/${route}?${new URLSearchParams({ ns: 'quality', ...query })}`, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json' }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await res.text(); if (!res.ok) throw Error(`${method} ${route}: ${res.status} ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { return text; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function start() {
  const env = { AUTH_MODE: 'single', MDNEST_USER: 'quality', MDNEST_PASSWORD: password, MDNEST_JWT_SECRET: randomBytes(24).toString('hex'), NOTES_DIR: '/notes', FRONTEND_ORIGIN: 'http://localhost', ENABLE_AGENTS: 'true' };
  const extra = [];
  if (mode === 'openrouter') {
    Object.assign(env, { AGENTS_OPENROUTER_KEY_FILE: '/run/secrets/quality-key', AGENTS_OPENROUTER_BASE_URL: provider.base, AGENTS_OPENROUTER_MODELS: provider.model, AGENTS_OPENROUTER_DAILY_LIMIT: String(maxCalls) });
    extra.push('-v', `${resolve(provider.key)}:/run/secrets/quality-key:ro`);
  }
  const started = spawnSync('docker', ['run', '-d', '--name', name, '-p', '127.0.0.1:0:8080', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), ...extra, '-v', `${notes}:/notes`, image], { encoding: 'utf8' });
  if (started.status !== 0) throw Error('The server did not start: ' + started.stderr.slice(0, 300));
  base = 'http://127.0.0.1:' + spawnSync('docker', ['port', name, '8080/tcp'], { encoding: 'utf8' }).stdout.trim().split('\n')[0].split(':').pop();
  for (let i = 0; ; i++) { try { if ((await fetch(base + '/api/config')).ok) break; } catch {} if (i > 60) throw Error('The server never became healthy'); await sleep(500); }
  token = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'quality', password }) })).json()).token;
  if (mode !== 'login') return;
  await mkdir(join(home, '.config/mdnest/servers'), { recursive: true });
  await writeFile(join(home, '.config/mdnest/servers/quality'), `url=${base}\ntoken=${token}\n`, { mode: 0o600 });
  runner = spawn('bash', [cli, 'agent', 'serve', '@quality/quality'], { cwd: home, env: { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR || '/tmp', LANG: 'C.UTF-8', MDNEST_AGENT_SKILLS: '0', ...(process.env.CLAUDE_CODE_OAUTH_TOKEN ? { CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN } : { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, MDNEST_AGENT_PASS_ENV: 'ANTHROPIC_API_KEY' }) }, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = ''; runner.stderr.on('data', (b) => { log += b; });
  for (let i = 0; ; i++) {
    const found = (await api('GET', 'agents')).agents?.find((a) => a.handle === 'Guide'); if (found?.runnable) break;
    if (i > 90) throw Error('The agent never became ready: ' + (found?.whyNot || '') + '\n' + log.slice(0, 1500)); await sleep(1000);
  }
}
// Models write narrow spaces, long hyphens and curly quotes; none of that is wrong.
function plain(text) { return text.normalize('NFKC').replace(/\s+/g, ' ').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019]/g, "'"); }
function says(answer, pattern) { return new RegExp(pattern, 'i').test(answer); }
function notThere(answer) { return /\b(no|not|n't|cannot|nothing|none|never|without|missing|unable)\b|n['’]t\b/i.test(answer); }
function score(q, text) {
  const why = [], answer = plain(text);
  for (const p of q.all || []) if (!says(answer, p)) why.push('missing ' + p);
  for (const p of q.none || []) if (says(answer, p)) why.push('has ' + p);
  if (q.maxLength && answer.length > q.maxLength) why.push(`longer than ${q.maxLength} characters`);
  if (q.absent && !(notThere(answer) && /note|folder|knowledge|material|context|information|find|found|contain|mention/i.test(answer))) why.push('does not say it is not in the notes');
  return { ok: why.length === 0, why: why.join('; '), cited: q.cites ? answer.includes(q.cites) : null };
}
// Messages from yesterday, with a failed call marked as the server marks it.
const earlier = (q) => (q.before || []).map(([author, text], i) => {
  const failed = author === 'System', meta = failed ? { globalAgentError: 'Guide' } : null;
  return `\n#### ${author} · ${new Date(Date.now() - 86400e3 + i * 5000).toISOString().replace(/\.\d+/, '')}\n<!-- mdnest:msg id="m_before${String(i).padStart(18, '0')}" type="${failed ? 'error' : ''}" reply_to="" meta="${JSON.stringify(meta).replace(/"/g, '&#34;')}" -->\n\n${text}\n`;
}).join('');
async function ask(q, run) {
  const path = `Chats/${q.id}-${run}.md`, began = Date.now();
  await writeFile(join(notes, 'quality', path), '---\nmdnest-chat: true\n---\n' + earlier(q)); await chmod(join(notes, 'quality', path), 0o666);
  for (const line of q.history || []) await api('POST', 'chat', { path }, line);
  const asked = await api('POST', 'agents/ask', { path, handle: 'Guide' }, q.ask);
  for (;;) {
    const reply = (await api('GET', 'chat', { path })).messages.find((m) => m.reply_to === asked.message.id && m.id !== asked.message.id);
    if (reply) { const seconds = Math.round((Date.now() - began) / 1000); return reply.author === 'Guide' ? { answer: reply.text, seconds, ...score(q, reply.text) } : { answer: reply.text, seconds, ok: false, failed: true, why: 'no answer: ' + reply.text, cited: null }; }
    if (Date.now() - began > 330000) return { answer: '', seconds: 330, ok: false, failed: true, why: 'no reply', cited: null };
    await sleep(500);
  }
}
const results = {};
try {
  await prepare(); await start();
  let refused = 0;
  for (let run = 1; run <= runs && refused < 3; run++) for (const q of questions) {
    const r = await ask(q, run); (results[q.id] ||= []).push(r);
    refused = r.failed ? refused + 1 : 0;
    console.error(`run ${run} ${q.id}: ${r.ok ? 'ok' : 'WRONG (' + r.why + ')'} ${r.seconds}s`);
    if (refused >= 3) { console.error('Three calls in a row failed. Stopping, in case of a billing or quota error.'); break; }
  }
  if (mode === 'openrouter') console.error('Provider calls used: ' + spawnSync('docker', ['exec', name, 'sh', '-c', 'cat "${SECRETS_DIR:-/notes/.secrets}"/agents-usage.json'], { encoding: 'utf8' }).stdout.trim());
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await cleanup(); }
report(results, mode, model);
if (out) await writeFile(out, JSON.stringify({ mode, model, runs, results }, null, 1));
function report(graded, mode, model) {
  let right = 0, total = 0;
  console.log(`\n| Question | Kind | Right | Cited |\n|---|---|---|---|`);
  for (const q of questions) {
    const rows = graded[q.id] || []; right += rows.filter((r) => r.ok).length; total += rows.length;
    console.log(`| ${q.id} | ${q.kind} | ${rows.filter((r) => r.ok).length}/${rows.length} | ${q.cites ? rows.filter((r) => r.cited).length + '/' + rows.length : '-'} |`);
  }
  console.log(`| **Total** | ${mode}${model ? ', ' + model : ''} | **${right}/${total}** | |`);
}
