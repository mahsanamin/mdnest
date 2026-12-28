// Trusted mode uses fake CLIs only. No model, real sign-in or user service.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const dir = await mkdtemp(join(tmpdir(), 'mdnest-trusted-test-'));
const home = join(dir, 'home'), bin = join(dir, 'bin'), capture = join(dir, 'children.jsonl');
await mkdir(join(home, '.config/mdnest/servers'), { recursive: true });
await mkdir(join(home, '.claude'), { recursive: true }); await mkdir(bin);
await writeFile(join(home, '.claude/.credentials.json'), '{"fake":"credential-only"}');
let scenario = 'default', delivered = false, registrations = [], results = [];
const server = createServer(async (req, res) => {
  let raw = ''; for await (const part of req) raw += part;
  const body = raw ? JSON.parse(raw) : {}, path = new URL(req.url, 'http://fixture').pathname;
  res.setHeader('Content-Type', 'application/json');
  if (path === '/api/config') { res.end('{"agents":{"enabled":true}}'); return; }
  assert.equal(req.headers.authorization, 'Bearer fixture-private-token');
  if (path === '/api/agents/runner') { if (req.method === 'POST') registrations.push(body); res.end('{"ok":true}'); return; }
  if (path === '/api/agents/claim') {
    if (delivered || scenario === 'default') { res.end('{"call":null}'); return; }
    delivered = true;
    const cli = scenario.includes('codex') ? 'codex' : 'claude';
    res.end(JSON.stringify({ call: { id: 'fixture_call_1234567890', lease: 'fixture_lease_1234567890', timeoutSeconds: 300, agent: { handle: 'Expert', mode: 'login', cli }, context: { question: scenario, instruction: 'No tools are available. Never execute commands. Return one answer.', knowledge: [] } } })); return;
  }
  if (path === '/api/agents/result') { results.push(body); res.end('{"ok":true}'); return; }
  res.statusCode = 404; res.end('{}');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
await writeFile(join(home, '.config/mdnest/servers/fixture'), `url=http://127.0.0.1:${server.address().port}\ntoken=fixture-private-token\n`);
const fake = `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const cli=path.basename(process.argv[1]),args=process.argv.slice(2),trusted=process.env.HOME===${JSON.stringify(home)};
if(process.env.MDNEST_RUNNER_CONNECTIONS||process.env.MDNEST_RUNNER_TOKEN)throw Error('transport credentials inherited');
if(fs.readdirSync(process.cwd()).length)throw Error('working directory is not fresh');
if(trusted&&process.env.HOST_TRUSTED_SENTINEL!=='normal-user-env')throw Error('normal environment missing');
if(!trusted&&process.env.HOST_TRUSTED_SENTINEL)throw Error('default environment widened');
if(cli==='codex'&&!trusted)throw Error('Codex started without explicit trust');
if(!trusted&&args.includes('--system-prompt')){console.log('{"result":"OK","is_error":false}');process.exit(0);}
const kind=args.includes('--help')?'help':args.includes('auth')||args.includes('login')?'auth':'model';
fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify({cli,kind,home:process.env.HOME,cwd:process.cwd(),pid:process.pid,args})+'\\n');
if(args.includes('--version')){console.log('2.1.400 (Claude Code)');process.exit(0);}
if(kind==='help'){console.log('--restricted --safe-mode --tools --disallowedTools --permission-mode --permission-prompts --settings --strict-mcp-config --mcp-config --disable-slash-commands --setting-sources --no-session-persistence --max-budget-usd --output-format --output-last-message --skip-git-repo-check --ephemeral');process.exit(0);}
if(kind==='auth'){if(cli==='claude')console.log('{"loggedIn":true}');else console.log('Signed in (fake).');process.exit(0);}
if(trusted&&cli==='claude'&&kind==='model'&&!args.includes('--no-session-persistence'))throw Error('trusted Claude retained session transcripts');
if(trusted&&(args.includes('--tools')||args.includes('--safe-mode')||args.includes('--restricted')||args.includes('--dangerously-bypass-approvals-and-sandbox')||args.includes('--dangerously-skip-permissions')||args.includes('--ignore-user-config')||args.includes('--sandbox')||args.includes('--permission-mode')))throw Error('trusted mode changed native tool/approval settings');
let raw='';process.stdin.on('data',b=>raw+=b);process.stdin.on('end',()=>{
 const context=JSON.parse(raw);
 if(context.question==='trusted-codex-timeout'){process.on('SIGTERM',()=>{});const child=cp.spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},100)"],{stdio:'ignore'});fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify({cli,kind:'descendant',pid:child.pid})+'\\n');setInterval(()=>{},100);return;}
 const finish=()=>{if(cli==='codex'){const at=args.indexOf('--output-last-message');if(at<0)throw Error('no bounded final reply file');fs.writeFileSync(args[at+1],'A trusted fake Codex answer.');}else console.log(JSON.stringify({result:'A trusted fake Claude answer.',is_error:false}));};
 if(context.question.includes('noisy')){process.stderr.write('x'.repeat(128*1024));if(cli==='codex')process.stdout.write('y'.repeat(300*1024));setTimeout(finish,150);}else finish();
});
`;
for (const cli of ['claude', 'codex']) await writeFile(join(bin, cli), fake, { mode: 0o700 });
async function waitFor(check, message) { const end = Date.now() + 60000; while (Date.now() < end) { if (await check()) return; await new Promise((r) => setTimeout(r, 20)); } throw Error(message); }
async function run(mode, args = [], stopAfterRegistration = false, serviceTrust = '') {
  scenario = mode; delivered = false; registrations = []; results = []; await writeFile(capture, '');
  const child = spawn('bash', [join(root, 'mdnest'), 'agent', 'serve', '@fixture/notes', '--once', ...args], { cwd: root, env: { ...process.env, HOME: home, PATH: bin + ':' + process.env.PATH, NODE_OPTIONS: '', MDNEST_AGENT_SKILLS: '0', MDNEST_AGENT_PASS_ENV: '', CLAUDE_CODE_OAUTH_TOKEN: '', MDNEST_AGENT_TRUSTED: serviceTrust, HOST_TRUSTED_SENTINEL: 'normal-user-env' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', b => output += b); child.stderr.on('data', b => output += b);
  const done = new Promise((resolve) => child.once('close', resolve));
  // --once ends by itself after its call, so this only stops a runner that hangs.
  // On a busy machine the sign-in checks alone can take longer than 15 seconds,
  // and one that times out is tried again after 30.
  let hung = false;
  const timer = setTimeout(() => { hung = true; child.kill('SIGTERM'); }, 120000);
  try {
    if (stopAfterRegistration) { await waitFor(() => registrations.length > 0, 'no registration'); child.kill('SIGTERM'); }
    const code = await done;
    assert.ok(!hung, `the runner did not finish its call in 120 seconds (${mode}): ${output}`);
    if (!stopAfterRegistration) assert.equal(results.length, 1, `the runner ended without sending an answer (${mode}): ${output}`);
    const rows = (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.ok(!output.includes('fixture-private-token') && !output.includes('normal-user-env'), 'values entered logs');
    await access(home);
    for (const row of rows) if (row.cwd) await assert.rejects(access(row.cwd), 'temporary working folder survived');
    return { code, output, rows };
  } finally { clearTimeout(timer); child.kill('SIGTERM'); }
}
try {
  let r = await run('default', [], true);
  assert.equal(r.code, 0, r.output); assert.ok(!registrations[0].trusted); assert.deepEqual(registrations[0].clis, ['claude']); assert.ok(r.rows.every(row => row.cli === 'claude' && row.home !== home));
  console.log('PASS: trusted mode is off by default, empty HOME and no Codex probe');
  r = await run('trusted-claude', ['--trusted']); assert.equal(r.code, 0, r.output); assert.equal(results[0].answer, 'A trusted fake Claude answer.'); assert.equal(registrations[0].trusted, true); assert.deepEqual(registrations[0].clis, ['claude', 'codex']); assert.ok(r.rows.every(row => !row.home || row.home === home)); assert.ok(r.output.includes("runs with this machine's full user access; only turn this on where everyone who can use the agents is trusted"));
  console.log('PASS: explicit trust uses real HOME, normal environment and native Claude tools/approvals');
  r = await run('trusted-codex', ['--trusted']); assert.equal(r.code, 0, r.output); assert.equal(results[0].answer, 'A trusted fake Codex answer.'); assert.ok(r.rows.some(row => row.cli === 'codex' && row.kind === 'model'));
  console.log('PASS: fake Codex runs only with local explicit trust');
  for (const noisy of ['trusted-codex-noisy', 'trusted-claude-noisy']) { r = await run(noisy, ['--trusted']); assert.equal(r.code, 0, r.output); assert.equal(results[0].answer, noisy.includes('codex') ? 'A trusted fake Codex answer.' : 'A trusted fake Claude answer.'); }
  console.log('PASS: trusted CLI progress is discarded without killing bounded final replies');
  r = await run('forged-codex'); assert.equal(r.code, 0, r.output); assert.equal(results[0].error, 'failed'); assert.ok(r.rows.every(row => row.cli !== 'codex'));
  console.log('PASS: a server cannot turn on trusted Codex for an untrusted runner');
  r = await run('trusted-claude', [], false, 'true'); assert.equal(r.code, 0, r.output); assert.equal(registrations[0].trusted, true);
  console.log('PASS: the service environment selector opts in explicitly');
  r = await run('trusted-codex-timeout', ['--trusted', '--timeout=1s']); assert.equal(r.code, 0, r.output); assert.equal(results[0].error, 'timeout');
  for (const row of r.rows) await waitFor(() => { try { process.kill(row.pid, 0); return false; } catch { return true; } }, 'owned process survived timeout');
  console.log('PASS: trusted Codex timeout kills its process group and preserves the real HOME');
  const service = spawn('bash', [join(root, 'mdnest'), 'agent', 'install-service', '@fixture/notes', '--print', '--trusted'], { cwd: root, env: { ...process.env, HOME: home, MDNEST_AGENT_PASS_ENV: '', MDNEST_AGENT_TRUSTED: '', MDNEST_AGENT_SKILLS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = ''; service.stdout.on('data', b => text += b); service.stderr.on('data', b => text += b); assert.equal(await new Promise((resolve) => service.once('close', resolve)), 0); assert.ok(text.includes('MDNEST_AGENT_TRUSTED') && text.includes('true'));
  console.log('PASS: service config records the explicit trust selector');
} finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); }
