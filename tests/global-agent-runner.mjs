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
await writeFile(join(home, '.claude/.credentials.json'), '{"fake":"old-login-must-not-be-copied"}', { mode: 0o600 });
await writeFile(join(home, '.claude/settings.json'), '{"mustNotLoad":true}');
await writeFile(join(home, '.claude/CLAUDE.md'), 'Must never enter an isolated child.');
await writeFile(join(home, '.claude.json'), '{"mcpServers":{"mustNotLoad":{}}}');
// Speed up only the parent's heartbeat/probe intervals. The AI child must not
// inherit NODE_OPTIONS, so its clock and process cleanup stay real.
const clock = join(dir, 'clock.cjs');
await writeFile(clock, 'const original=setInterval;global.setInterval=(fn,ms,...args)=>original(fn,ms===30000?50:ms,...args);');
const notSignedIn = () => ['signed-out', 'refused-token', 'missing-env', 'old-cli', 'missing-flag'].includes(scenario);
const tokenScenario = () => ['token', 'refused-token', 'lapses'].includes(scenario);
const lockFlags = ['--restricted', '--safe-mode', '--tools', '--disallowedTools', '--permission-mode', '--permission-prompts', '--settings', '--strict-mcp-config', '--mcp-config', '--disable-slash-commands', '--setting-sources', '--no-session-persistence', '--max-budget-usd'];
let registered = [];
// What the server may answer to one call for notes. Only the first set is
// honest; the runner must refuse the others before anything is written.
const goodNotes = [{ path: 'Shared/a.md', content: 'Allowed reference.', changed: 1760000000000 }, { path: 'Shared/sub/b.md', content: 'Second note.' }, { path: 'Shared/A.MD', content: 'Same name in another case.' }];
const badPaths = ['../escape.md', '/tmp/escape.md', 'Shared/../../escape.md', 'Shared/CLAUDE.md', 'agents.md', '.claude/settings.md', 'Shared/.hidden/x.md', 'Shared/x.json', 'Shared//x.md', 'Shared\\x.md', 'Shared/x\u0000.md', ''];
let notesReply = { instruction: 'Use the files', notes: goodNotes, notice: 'Left out of this folder: 1 chat.' }, notesStatus = 200, agentModel = '';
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
    else { heartbeats++; registered.push(body.clis); if (scenario !== 'lapses') assert.deepEqual(body.clis, notSignedIn() ? [] : ['claude']); assert.deepEqual(body.forwardedEnv || [], ['forwarded', 'service-forwarded'].includes(scenario) ? ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'] : tokenScenario() ? ['CLAUDE_CODE_OAUTH_TOKEN'] : []); }
    res.end('{"ok":true}'); return;
  }
  if (url.pathname === '/api/agents/claim') {
    if (delivered || notSignedIn()) { res.end('{"call":null}'); return; }
    delivered = true;
    res.end(JSON.stringify({ call: { id: 'call_fixture_1234567890', lease: 'lease_fixture_1234567890', timeoutSeconds: 300,
      agent: { handle: 'Expert', mode: 'login', cli: scenario === 'bad-cli' ? 'sh' : 'claude', model: agentModel },
      context: { question: scenario, instruction: 'Reference only', knowledge: [{ path: 'Shared/a.md', title: 'A', content: 'Allowed reference.', etag: 'v1' }, { path: 'Shared/cut.md', title: 'Cut', content: 'Part', cut: true }], files: ['Shared/a.md'] } } })); return;
  }
  if (url.pathname === '/api/agents/notes') {
    assert.deepEqual(body, { id: 'call_fixture_1234567890', runner: body.runner, lease: 'lease_fixture_1234567890' });
    res.statusCode = notesStatus; res.end(JSON.stringify({ ...notesReply, ...(scenario === 'edit' ? { editable: true } : {}) })); return;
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
const kind=args.includes('--version')?'version':args.includes('--help')?'help':args.includes('auth')?'auth':args.includes('--system-prompt')?'check':'model';
if(home===${JSON.stringify(home)}||(kind!=='model'&&fs.readdirSync(process.cwd()).length))throw Error('not isolated');
if(process.env.HOST_SECRET||process.env.NODE_OPTIONS||process.env.ANTHROPIC_API_KEY||Object.keys(process.env).some(k=>k.startsWith('MDNEST_')))throw Error('inherited secrets or mdnest credentials');
const forwarded=fs.existsSync(${JSON.stringify(join(dir, 'expect-forwarded'))});
if(forwarded){if(process.env.ANTHROPIC_AUTH_TOKEN!=='fake-host-auth-must-not-reach-child'||process.env.ANTHROPIC_BASE_URL!=='http://example.invalid')throw Error('explicit authentication variables missing');}
else if(process.env.ANTHROPIC_AUTH_TOKEN||process.env.ANTHROPIC_BASE_URL)throw Error('unlisted authentication variables inherited');
if(fs.existsSync(path.join(home,'.config/mdnest/servers/local'))||fs.existsSync(path.join(home,'.claude/settings.json'))||fs.existsSync(path.join(home,'.claude/CLAUDE.md'))||fs.existsSync(path.join(home,'.claude.json')))throw Error('copied host configuration');
if(fs.existsSync(path.join(home,'.claude')))throw Error('a host Claude folder was copied');
const token=fs.existsSync(${JSON.stringify(join(dir, 'expect-token'))});
if(token?process.env.CLAUDE_CODE_OAUTH_TOKEN!=='fake-setup-token-must-not-be-logged':process.env.CLAUDE_CODE_OAUTH_TOKEN)throw Error('wrong subscription token forwarding');
const files=kind==='model'?fs.readdirSync(process.cwd(),{recursive:true}).filter(f=>fs.statSync(f).isFile()).sort():[];
fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify({kind,home,cwd:process.cwd(),pid:process.pid,args,files})+'\\n');
if(kind==='version'){console.log((fs.existsSync(${JSON.stringify(join(dir, 'old'))})?'2.1.313':'2.1.314')+' (Claude Code)');process.exit(0);}
if(kind==='help'){const flags=${JSON.stringify(lockFlags)};const missing=fs.existsSync(${JSON.stringify(join(dir, 'missing-flag'))})?fs.readFileSync(${JSON.stringify(join(dir, 'missing-flag'))},'utf8'):'';console.log(flags.filter(f=>f!==missing).join(' '));process.exit(0);}
if(kind==='auth'){console.log(JSON.stringify({loggedIn:!fs.existsSync(${JSON.stringify(join(dir, 'signed-out'))})}));process.exit(0);}
const value=flag=>args[args.indexOf(flag)+1];
if(value('--tools')!==(kind==='check'?'':'Read,Grep,Glob')||value('--disallowedTools')!=='Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,Agent,mcp__*'||JSON.parse(value('--settings')).permissions.blockReadsOutsideWorkingDirectories!==true||!(Number(value('--max-turns'))>0)||!(Number(value('--max-budget-usd'))>0)||args.includes('--add-dir')||args.some(a=>/dangerously|bypass/i.test(a))||args[args.indexOf('--setting-sources')+1]!==''||!args.includes('--safe-mode')||!args.includes('--restricted')||!args.includes('--strict-mcp-config')||!args.includes('--disable-slash-commands')||!args.includes('--no-session-persistence')||args[args.indexOf('--permission-mode')+1]!=='dontAsk'||args[args.indexOf('--permission-prompts')+1]!=='none'||Object.keys(JSON.parse(args[args.indexOf('--mcp-config')+1]).mcpServers).length)throw Error('unsafe tool or configuration flags');
if(kind==='model'&&args.includes('--model')!==fs.existsSync(${JSON.stringify(join(dir, 'model'))}))throw Error('the agent model was not applied');
if(args.includes('--model')===forwarded&&kind==='check')throw Error('the test call must name the small model only on the default endpoint');
if(kind==='check'||fs.existsSync(${JSON.stringify(join(dir, 'lapsed'))})){
 if(fs.existsSync(${JSON.stringify(join(dir, 'refused'))})||kind==='model'){console.log(JSON.stringify({is_error:true,subtype:'success',api_error_type:'authentication_error',api_error_status:401,result:'Failed to authenticate.'}));process.exit(1);}
 console.log(JSON.stringify({result:'OK',is_error:false}));process.exit(0);
}
let input='';process.stdin.on('data',c=>input+=c);process.stdin.on('end',()=>{
 const context=JSON.parse(input);if(context.instruction!=='Use the files'||JSON.stringify(context.knowledge)!==(context.question==='edit'?JSON.stringify([{path:'Shared/a.md',title:'A',content:'Allowed reference.',etag:'v1'}]):undefined)||context.files||context.bestMatches[0].path!=='Shared/a.md'||!context.leftOut.includes('1 chat'))throw Error('wrong context');
 if(fs.readFileSync('Shared/a.md','utf8')!=='Allowed reference.'||fs.readFileSync('Shared/sub/b.md','utf8')!=='Second note.'||fs.statSync('Shared/a.md').mtimeMs!==1760000000000)throw Error('the notes are not in the work folder');
 if(context.question==='max-turns'){console.log(JSON.stringify({is_error:true,subtype:'error_max_turns',result:null}));process.exit(1);}
 if(context.question==='unknown-model'){console.log(JSON.stringify({is_error:true,api_error_status:404,result:'not found'}));process.exit(1);}
 if(context.question==='timeout'){
  process.on('SIGTERM',()=>{});const descendant=cp.spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},100)"],{stdio:'ignore'});fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify({kind:'descendant',pid:descendant.pid,home})+'\\n');setInterval(()=>{},100);return;
 }
 setTimeout(()=>console.log(JSON.stringify({result:'A safe fake answer.',is_error:false})),120);
});
`, { mode: 0o700 });

let missingFlag = '';
async function waitFor(check, message, limit = 10000) {
  const end = Date.now() + limit;
  while (Date.now() < end) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 20)); }
  throw Error(message);
}
async function run(mode, args = [], stopAfterRegistration = false) {
  scenario = mode; delivered = false; requests = []; results = []; registered = []; heartbeats = 0; unregistered = false;
  await writeFile(capture, '');
  for (const [file, on] of [['expect-token', tokenScenario()], ['refused', mode === 'refused-token'], ['lapsed', mode === 'lapses']]) if (on) await writeFile(join(dir, file), '1'); else await rm(join(dir, file), { force: true });
  await writeFile(join(dir, 'missing-flag'), mode === 'missing-flag' ? missingFlag : '');
  for (const [file, on] of [['old', mode === 'old-cli'], ['model', agentModel !== '']]) if (on) await writeFile(join(dir, file), '1'); else await rm(join(dir, file), { force: true });
  if (mode === 'signed-out') await writeFile(join(dir, 'signed-out'), '1'); else await rm(join(dir, 'signed-out'), { force: true });
  if (['forwarded', 'service-forwarded'].includes(mode)) await writeFile(join(dir, 'expect-forwarded'), '1'); else await rm(join(dir, 'expect-forwarded'), { force: true });
  const child = spawn('bash', [join(root, 'mdnest'), 'agent', 'serve', '@fixture/notes', '--once', ...args], {
    // CLAUDE_CONFIG_DIR from the host would point the credential bridge at
    // the developer's real Claude folder instead of the fixture HOME.
    cwd: root, env: { ...process.env, CLAUDE_CONFIG_DIR: '', HOME: home, PATH: bin + ':' + process.env.PATH, HOST_SECRET: 'must-not-reach-child', ANTHROPIC_AUTH_TOKEN: 'fake-host-auth-must-not-reach-child', ANTHROPIC_BASE_URL: 'http://example.invalid', ANTHROPIC_API_KEY: 'unlisted-fake-key-must-not-reach-child', CLAUDE_CODE_OAUTH_TOKEN: tokenScenario() || mode === 'forwarded' ? 'fake-setup-token-must-not-be-logged' : '', MDNEST_AGENT_PASS_ENV: mode === 'service-forwarded' ? 'ANTHROPIC_AUTH_TOKEN,ANTHROPIC_BASE_URL' : '', MDNEST_AGENT_TRUSTED: '', NODE_OPTIONS: '--require ' + clock, MDNEST_AGENT_SKILLS: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = ''; child.stdout.on('data', (b) => output += b); child.stderr.on('data', (b) => output += b);
  const exited = new Promise((resolve) => child.once('close', (code) => resolve(code)));
  const timer = setTimeout(() => child.kill('SIGTERM'), 15000);
  try {
    if (stopAfterRegistration) { await waitFor(() => heartbeats >= Number(stopAfterRegistration), 'no runner registration'); child.kill('SIGTERM'); }
    const code = await exited;
    const rows = (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.ok(!output.includes('mdnest_fake_runner_token') && !output.includes('must-not-reach-child') && !output.includes('must-not-be-logged'), 'runner logged credentials');
    for (const row of rows) if (row.home) await assert.rejects(access(row.home), 'temporary sign-in home survived');
    return { code, output, rows };
  } finally { clearTimeout(timer); child.kill('SIGTERM'); }
}
try {
  let r = await run('success');
  assert.equal(r.code, 0, r.output); assert.equal(results.length, 1); assert.equal(results[0].answer, 'A safe fake answer.');
  assert.ok(heartbeats >= 2, 'heartbeat did not continue during a call'); assert.ok(unregistered, 'runner did not unregister');
  assert.equal(r.rows.filter((row) => row.kind === 'model').length, 1);
  assert.ok(requests.every((request) => ['/api/config', '/api/agents/runner', '/api/agents/claim', '/api/agents/notes', '/api/agents/result'].includes(request.path)), 'the host fetched notes with its own token');
  assert.deepEqual(r.rows.find((row) => row.kind === 'model').files, ['Shared/a.md', 'Shared/sub/b.md'].concat(r.rows.find((row) => row.kind === 'model').files.filter((f) => f === 'Shared/A.MD')), 'the work folder must hold only the notes');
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
  assert.match(r.output, /claude setup-token/); assert.match(r.output, /--pass-env ANTHROPIC_API_KEY/);
  assert.equal(r.output.split('claude setup-token').length, 2, 'the sign-in steps were repeated on every check');
  assert.ok(!r.rows.some((row) => row.kind === 'check'), 'a test call was made with no sign-in at all');
  console.log('PASS: signed-out CLI is not advertised as runnable, and the steps are printed once');
  r = await run('token'); assert.equal(r.code, 0, r.output); assert.equal(results[0].answer, 'A safe fake answer.');
  assert.equal(r.rows.filter((row) => row.kind === 'check').length, 1, 'the test call must run once, not on every check'); assert.ok(heartbeats >= 2);
  console.log('PASS: a subscription token is forwarded without a flag, an API key is not, and one test call proves it');
  r = await run('refused-token', [], 5); assert.equal(r.code, 0, r.output);
  assert.equal(r.rows.filter((row) => row.kind === 'check').length, 1, 'a refused sign-in was retried on every check');
  assert.match(r.output, /refused the sign-in/); assert.match(r.output, /claude setup-token/); assert.ok(unregistered);
  console.log('PASS: a refused token keeps the runner connected, advertises nothing and prints the steps');
  r = await run('missing-env', ['--pass-env', 'CLAUDE_CODE_OAUTH_TOKEN'], 3); assert.equal(r.code, 0, r.output);
  assert.equal(r.rows.length, 0, 'a CLI started although a selected variable was missing'); assert.match(r.output, /CLAUDE_CODE_OAUTH_TOKEN was selected but is unset/);
  console.log('PASS: a missing selected variable stops Claude, not the runner, so a service does not restart in a loop');
  r = await run('lapses'); assert.equal(r.code, 0, r.output); assert.equal(results[0].error, 'signed-out');
  console.log('PASS: a sign-in refused during a call is reported as a failure');
  r = await run('edit'); assert.equal(results[0].answer, 'A safe fake answer.', r.output);
  console.log('PASS: only for a note change, Claude also gets the notes the server supplied whole');
  r = await run('max-turns'); assert.equal(results[0].error, 'turns', r.output);
  console.log('PASS: running out of steps is reported as that, not as a general failure');
  agentModel = 'sonnet'; r = await run('success'); assert.equal(results[0].answer, 'A safe fake answer.', r.output);
  const modelArgs = r.rows.find((row) => row.kind === 'model').args; assert.equal(modelArgs[modelArgs.indexOf('--model') + 1], 'sonnet');
  r = await run('unknown-model'); assert.equal(results[0].error, 'model', r.output);
  agentModel = '--add-dir=/'; r = await run('success'); assert.equal(results[0].error, 'model', r.output); assert.ok(!r.rows.some((row) => row.kind === 'model')); agentModel = '';
  console.log('PASS: the agent model is applied, an unknown one is named, and one that looks like a flag never reaches the CLI');
  for (const path of badPaths) {
    notesReply = { instruction: 'Use the files', notes: [goodNotes[0], { path, content: 'ESCAPED' }] };
    r = await run('success'); assert.equal(results[0].error, 'failed', JSON.stringify(path)); assert.ok(!r.rows.some((row) => row.kind === 'model'), 'Claude ran after a bad path: ' + JSON.stringify(path));
    await assert.rejects(access('/tmp/escape.md'));
  }
  notesReply = { error: 'refused' }; notesStatus = 403; r = await run('success'); assert.equal(results[0].error, 'failed'); assert.ok(!r.rows.some((row) => row.kind === 'model'));
  notesReply = { instruction: 'Use the files', notes: goodNotes, notice: '1 chat' }; notesStatus = 200;
  console.log('PASS: a note path that leaves the folder or names an AI instruction file stops the call');
  r = await run('old-cli', [], 2); assert.equal(r.code, 0, r.output); assert.match(r.output, /2\.1\.314 or newer/); assert.ok(!r.rows.some((row) => ['check', 'model'].includes(row.kind)));
  for (missingFlag of lockFlags) {
    r = await run('missing-flag', [], 1); assert.ok(!r.rows.some((row) => ['auth', 'check', 'model'].includes(row.kind)), missingFlag + ' is not required');
  }
  console.log('PASS: a CLI that is too old or lacks any lockdown flag makes login mode unavailable');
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
