// Named-agent host runner contracts. Every CLI and HTTP response is fake.
// No provider, real sign-in, live notes or user service is used.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

assert.ok(Number(process.versions.node.split('.')[0]) >= 22, 'Node 22 or newer is required');
const root = resolve(import.meta.dirname, '..');
const dir = await mkdtemp(join(tmpdir(), 'mdnest-global-runner-test-'));
const home = join(dir, 'home'), bin = join(dir, 'bin'), capture = join(dir, 'children.jsonl');
await mkdir(join(home, '.config/mdnest/servers'), { recursive: true });
await mkdir(join(home, '.claude'), { recursive: true });
await mkdir(bin);
await writeFile(join(home, '.claude/.credentials.json'), '{"fake":"credential-only"}', { mode: 0o600 });
await writeFile(join(home, '.claude/settings.json'), '{"mustNotLoad":true}');
await writeFile(join(home, '.claude/CLAUDE.md'), 'Must never enter an isolated child.');
await writeFile(join(home, '.claude.json'), '{"mcpServers":{"mustNotLoad":{}}}');
// Speed up only the parent's heartbeat/probe intervals. The AI child must not
// inherit NODE_OPTIONS, so its clock and process cleanup stay real.
const clock = join(dir, 'clock.cjs');
await writeFile(clock, 'const original=setInterval;global.setInterval=(fn,ms,...args)=>original(fn,ms===30000?50:ms,...args);');
let scenario = 'success', delivered = false, requests = [], results = [], heartbeats = 0, unregistered = false;
const server = createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, 'http://fixture');
  const body = raw && url.pathname !== '/api/chat' ? JSON.parse(raw) : {};
  requests.push({ path: url.pathname, method: req.method, body });
  res.setHeader('Content-Type', 'application/json');
  if (url.pathname === '/api/config') { res.end(JSON.stringify({ agents: { enabled: scenario !== 'off' } })); return; }
  assert.equal(req.headers.authorization, 'Bearer mdnest_fake_runner_token');
  if (url.pathname === '/api/chat' && scenario === 'manual-header') {
    assert.equal(req.headers['x-mdnest-agent-call'], 'manual_reply_1234567890');
    assert.ok(!req.url.includes('manual_reply_1234567890') && !url.searchParams.has('agent_call'));
    res.end('{"status":"posted","count":2}'); return;
  }
  if (url.pathname === '/api/agents/runner') {
    if (req.method === 'DELETE') unregistered = true;
    else { heartbeats++; assert.deepEqual(body.clis, scenario === 'signed-out' ? [] : ['claude']); assert.deepEqual(body.forwardedEnv || [], ['forwarded', 'service-forwarded'].includes(scenario) ? ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'] : []); }
    res.end('{"ok":true}'); return;
  }
  if (url.pathname === '/api/agents/claim') {
    if (delivered || scenario === 'signed-out') { res.end('{"call":null}'); return; }
    delivered = true;
    res.end(JSON.stringify({ call: { id: 'call_fixture_1234567890', lease: 'lease_fixture_1234567890', timeoutSeconds: 300,
      agent: { handle: 'Expert', mode: 'login', cli: scenario === 'bad-cli' ? 'sh' : 'claude' },
      context: { question: scenario, instruction: 'Reference only', knowledge: [{ path: 'Shared/a.md', content: 'Allowed reference.' }] } } })); return;
  }
  if (url.pathname === '/api/agents/result') { results.push(body); res.end('{"ok":true}'); return; }
  res.statusCode = 404; res.end('{}');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
await writeFile(join(home, '.config/mdnest/servers/fixture'), `url=${base}\ntoken=mdnest_fake_runner_token\n`, { mode: 0o600 });
await writeFile(join(bin, 'claude'), `#!${process.execPath}
const fs=require('node:fs');const path=require('node:path');const cp=require('node:child_process');
const args=process.argv.slice(2),home=process.env.HOME;
if(home===${JSON.stringify(home)}||fs.readdirSync(process.cwd()).length)throw Error('not isolated');
if(process.env.HOST_SECRET||process.env.NODE_OPTIONS||process.env.ANTHROPIC_API_KEY||Object.keys(process.env).some(k=>k.startsWith('MDNEST_')))throw Error('inherited secrets or mdnest credentials');
const forwarded=fs.existsSync(${JSON.stringify(join(dir, 'expect-forwarded'))});
if(forwarded){if(process.env.ANTHROPIC_AUTH_TOKEN!=='fake-host-auth-must-not-reach-child'||process.env.ANTHROPIC_BASE_URL!=='http://example.invalid')throw Error('explicit authentication variables missing');}
else if(process.env.ANTHROPIC_AUTH_TOKEN||process.env.ANTHROPIC_BASE_URL)throw Error('unlisted authentication variables inherited');
if(fs.existsSync(path.join(home,'.config/mdnest/servers/local'))||fs.existsSync(path.join(home,'.claude/settings.json'))||fs.existsSync(path.join(home,'.claude/CLAUDE.md'))||fs.existsSync(path.join(home,'.claude.json')))throw Error('copied host configuration');
if(fs.readFileSync(path.join(home,'.claude/.credentials.json'),'utf8')!=='{"fake":"credential-only"}')throw Error('credential bridge missing');
const kind=args.includes('--help')?'help':args.includes('auth')?'auth':'model';
fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify({kind,home,cwd:process.cwd(),pid:process.pid,args})+'\\n');
if(kind==='help'){console.log('--tools --safe-mode --strict-mcp-config --setting-sources --no-session-persistence --permission-prompts');process.exit(0);}
if(kind==='auth'){console.log(JSON.stringify({loggedIn:!fs.existsSync(${JSON.stringify(join(dir, 'signed-out'))})}));process.exit(0);}
if(args[args.indexOf('--tools')+1]!==''||args[args.indexOf('--setting-sources')+1]!==''||!args.includes('--safe-mode')||!args.includes('--restricted')||!args.includes('--strict-mcp-config')||!args.includes('--disable-slash-commands')||!args.includes('--no-session-persistence')||args[args.indexOf('--permission-mode')+1]!=='dontAsk'||args[args.indexOf('--permission-prompts')+1]!=='none'||Object.keys(JSON.parse(args[args.indexOf('--mcp-config')+1]).mcpServers).length)throw Error('unsafe tool or configuration flags');
let input='';process.stdin.on('data',c=>input+=c);process.stdin.on('end',()=>{
 const context=JSON.parse(input);if(context.knowledge[0].content!=='Allowed reference.')throw Error('wrong context');
 if(context.question==='timeout'){
  process.on('SIGTERM',()=>{});const descendant=cp.spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},100)"],{stdio:'ignore'});fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify({kind:'descendant',pid:descendant.pid,home})+'\\n');setInterval(()=>{},100);return;
 }
 setTimeout(()=>console.log(JSON.stringify({result:'A safe fake answer.',is_error:false})),120);
});
`, { mode: 0o700 });

async function waitFor(check, message, limit = 10000) {
  const end = Date.now() + limit;
  while (Date.now() < end) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 20)); }
  throw Error(message);
}
async function run(mode, args = [], stopAfterRegistration = false) {
  scenario = mode; delivered = false; requests = []; results = []; heartbeats = 0; unregistered = false;
  await writeFile(capture, '');
  if (mode === 'signed-out') await writeFile(join(dir, 'signed-out'), '1'); else await rm(join(dir, 'signed-out'), { force: true });
  if (['forwarded', 'service-forwarded'].includes(mode)) await writeFile(join(dir, 'expect-forwarded'), '1'); else await rm(join(dir, 'expect-forwarded'), { force: true });
  const child = spawn('bash', [join(root, 'mdnest'), 'agent', 'serve', '@fixture/notes', '--once', ...args], {
    // CLAUDE_CONFIG_DIR from the host would point the credential bridge at
    // the developer's real Claude folder instead of the fixture HOME.
    cwd: root, env: { ...process.env, CLAUDE_CONFIG_DIR: '', HOME: home, PATH: bin + ':' + process.env.PATH, HOST_SECRET: 'must-not-reach-child', ANTHROPIC_AUTH_TOKEN: 'fake-host-auth-must-not-reach-child', ANTHROPIC_BASE_URL: 'http://example.invalid', ANTHROPIC_API_KEY: 'unlisted-fake-key-must-not-reach-child', MDNEST_AGENT_PASS_ENV: mode === 'service-forwarded' ? 'ANTHROPIC_AUTH_TOKEN,ANTHROPIC_BASE_URL' : '', MDNEST_AGENT_TRUSTED: '', NODE_OPTIONS: '--require ' + clock, MDNEST_AGENT_SKILLS: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = ''; child.stdout.on('data', (b) => output += b); child.stderr.on('data', (b) => output += b);
  const exited = new Promise((resolve) => child.once('close', (code) => resolve(code)));
  const timer = setTimeout(() => child.kill('SIGTERM'), 15000);
  try {
    if (stopAfterRegistration) { await waitFor(() => heartbeats > 0, 'no runner registration'); child.kill('SIGTERM'); }
    const code = await exited;
    const rows = (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.ok(!output.includes('mdnest_fake_runner_token') && !output.includes('must-not-reach-child'), 'runner logged credentials');
    for (const row of rows) if (row.home) await assert.rejects(access(row.home), 'temporary sign-in home survived');
    return { code, output, rows };
  } finally { clearTimeout(timer); child.kill('SIGTERM'); }
}
try {
  let r = await run('success');
  assert.equal(r.code, 0, r.output); assert.equal(results.length, 1); assert.equal(results[0].answer, 'A safe fake answer.');
  assert.ok(heartbeats >= 2, 'heartbeat did not continue during a call'); assert.ok(unregistered, 'runner did not unregister');
  assert.equal(r.rows.filter((row) => row.kind === 'model').length, 1);
  assert.ok(requests.every((request) => ['/api/config', '/api/agents/runner', '/api/agents/claim', '/api/agents/result'].includes(request.path)), 'the host fetched notes with its own token');
  console.log('PASS: isolated sign-in home, no inherited secrets/tools/MCP, heartbeat, one answer and cleanup');
  r = await run('forwarded', ['--pass-env', 'ANTHROPIC_AUTH_TOKEN,ANTHROPIC_BASE_URL']);
  assert.equal(r.code, 0, r.output); assert.equal(results[0].answer, 'A safe fake answer.');
  assert.ok(r.output.includes('ANTHROPIC_AUTH_TOKEN, ANTHROPIC_BASE_URL'), 'selected names were not shown');
  assert.ok(!JSON.stringify(requests).includes('fake-host-auth-must-not-reach-child') && !JSON.stringify(requests).includes('http://example.invalid'), 'credential values entered status');
  r = await run('service-forwarded'); assert.equal(r.code, 0, r.output); assert.equal(results[0].answer, 'A safe fake answer.');
  console.log('PASS: explicit and service forwarding sends only listed authentication variables, names-only logs/status');
  for (const name of ['PATH', 'HOME', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS']) {
    r = await run('refused-env', ['--pass-env', name]);
    assert.notEqual(r.code, 0); assert.equal(r.rows.length, 0); assert.equal(heartbeats, 0);
    assert.match(r.output, /authentication|forward/i);
  }
  console.log('PASS: refused environment names fail before CLI startup or registration');
  r = await run('timeout', ['--timeout=1s']);
  assert.equal(r.code, 0, r.output); assert.equal(results[0].error, 'timeout'); assert.ok(unregistered); assert.ok(r.rows.some((row) => row.kind === 'descendant'), 'the cleanup case did not create its descendant');
  for (const row of r.rows) await waitFor(() => { try { process.kill(row.pid, 0); return false; } catch { return true; } }, 'owned child or descendant survived');
  console.log('PASS: timeout terminates the owned process group and reports an error');
  r = await run('off'); assert.notEqual(r.code, 0); assert.equal(r.rows.length, 0); assert.equal(results.length, 0);
  console.log('PASS: Agents off never starts a CLI or registers a runner');
  r = await run('bad-cli'); assert.equal(r.code, 0, r.output); assert.equal(results[0].error, 'failed'); assert.ok(!r.rows.some((row) => row.kind === 'model'));
  console.log('PASS: a server cannot choose an arbitrary command');
  r = await run('signed-out', [], true); assert.equal(r.code, 0, r.output); assert.equal(results.length, 0); assert.ok(!requests.some((request) => request.path === '/api/agents/claim')); assert.ok(unregistered);
  console.log('PASS: signed-out CLI is not advertised as runnable');
  const service = spawn('bash', [join(root, 'mdnest'), 'agent', 'install-service', '@fixture/notes', '--print', '--pass-env', 'ANTHROPIC_AUTH_TOKEN,ANTHROPIC_BASE_URL'], { cwd: root, env: { ...process.env, HOME: home, ANTHROPIC_AUTH_TOKEN: 'fake-host-auth-must-not-reach-child', ANTHROPIC_BASE_URL: 'http://example.invalid', MDNEST_AGENT_PASS_ENV: '', MDNEST_AGENT_SKILLS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let serviceOutput = ''; service.stdout.on('data', (b) => serviceOutput += b); service.stderr.on('data', (b) => serviceOutput += b);
  assert.equal(await new Promise((resolve) => service.once('close', resolve)), 0);
  assert.ok(serviceOutput.includes('MDNEST_AGENT_PASS_ENV') && serviceOutput.includes('ANTHROPIC_AUTH_TOKEN,ANTHROPIC_BASE_URL'));
  assert.ok(!serviceOutput.includes('fake-host-auth-must-not-reach-child') && !serviceOutput.includes('http://example.invalid'));
  console.log('PASS: service config stores selected names only, never credential or endpoint values');
  scenario = 'manual-header';
  const posted = spawn('bash', [join(root, 'mdnest'), 'chat', 'post', '@fixture/notes/room.md', '-', '--as', 'Expert', '--agent-call', 'manual_reply_1234567890'], { cwd: root, env: { ...process.env, HOME: home, MDNEST_AGENT_SKILLS: '0' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let postedOutput = ''; posted.stdout.on('data', (b) => postedOutput += b); posted.stderr.on('data', (b) => postedOutput += b); posted.stdin.end('A Manual reply.');
  const postedCode = await new Promise((resolve) => posted.once('close', resolve));
  assert.equal(postedCode, 0, postedOutput); assert.ok(!postedOutput.includes('manual_reply_1234567890'), 'Manual reply id was logged');
  console.log('PASS: Manual reply ids travel only in a header, never a URL or CLI log');
} finally {
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(dir, { recursive: true, force: true });
}
