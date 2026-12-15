import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let enabled = true, askMode = 'login';
const requests = [];
const backend = createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), agentCall: req.headers['x-mdnest-agent-call'] });
  req.resume();
  req.on('end', () => {
    if (url.pathname === '/api/config') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ chat: true, agents: { enabled, modes: enabled ? ['manual', 'login'] : [] } })); return; }
    if (url.pathname === '/api/agents' && req.method === 'GET') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ agents: [{ handle: 'Expert', mode: 'manual', prompt: 'Help', memory: 'Public memory', knowledge: 'Shared // Plans', knowledgeFolders: ['Shared', 'Plans'], runnable: true, whyNot: '' }, { handle: 'NoFolder', mode: 'manual', knowledge: '', knowledgeFolders: [], runnable: false, whyNot: 'choose a knowledge folder' }], canManage: false })); return; }
    if (url.pathname === '/api/agents/ask') { res.end(JSON.stringify({ call: { id: askMode === 'manual' ? 'call_manual' : 'call_login', handle: 'Expert', messageId: 'm_question', state: askMode === 'manual' ? 'manual' : 'queued' }, agent: { handle: 'Expert', mode: askMode, prompt: 'Help', memory: 'Public memory', knowledge: 'Shared' } })); return; }
    if (url.pathname === '/api/agents/calls') { res.end(JSON.stringify({ calls: [{ id: 'call_login', handle: 'Expert', messageId: 'm_question', state: 'completed' }] })); return; }
    if (url.pathname === '/api/chat' && req.method === 'GET') { res.end(JSON.stringify({ messages: [{ author: 'Expert', text: 'A fake scoped answer.', reply_to: 'm_question', meta: { agentCall: 'call_login' } }] })); return; }
    if (url.pathname === '/api/chat' && req.headers['x-mdnest-agent-call'] === 'call_manual') { res.end('{"status":"posted","count":2}'); return; }
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'only workspace admins can change agent notes' }));
  });
});
await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${backend.address().port}`;

async function connect() {
  const transport = new StdioClientTransport({ command: process.execPath, args: ['index.js'], cwd: fileURLToPath(new URL('.', import.meta.url)), env: { ...process.env, MCP_TRANSPORT: 'stdio', MDNEST_URL: url, MDNEST_TOKEN: 'mdnest_fake_agent_test_token' } });
  const client = new Client({ name: 'agent-tests', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

let client;
try {
  client = await connect();
  const tools = await client.listTools();
  assert.ok(tools.tools.some((t) => t.name === 'list_agents'));
  const listing = await client.callTool({ name: 'list_agents', arguments: { namespace: 'notes' } });
  assert.notEqual(listing.isError, true);
  assert.match(listing.content[0].text, /Public memory/);
  const [expert, noFolder] = JSON.parse(listing.content[0].text).agents;
  assert.deepEqual(expert.knowledgeFolders, ['Shared', 'Plans']);
  assert.equal(noFolder.whyNot, 'choose a knowledge folder');
  const features = await client.callTool({ name: 'server_features', arguments: {} });
  assert.deepEqual(JSON.parse(features.content[0].text).agent_modes, ['manual', 'login']);
  assert.ok(tools.tools.some((t) => t.name === 'ask_agent'));
  let asked = await client.callTool({ name: 'ask_agent', arguments: { namespace: 'notes', path: 'Chats/test.md', handle: 'Expert', question: 'Explain notes', wait_seconds: 0 } });
  assert.notEqual(asked.isError, true); assert.equal(JSON.parse(asked.content[0].text).answer, 'A fake scoped answer.');
  asked = await client.callTool({ name: 'ask_agent', arguments: { namespace: 'notes', path: 'Chats/test.md', handle: 'Expert', call_id: 'call_login', wait_seconds: 0 } });
  assert.equal(JSON.parse(asked.content[0].text).call.state, 'completed');
  askMode = 'manual';
  asked = await client.callTool({ name: 'ask_agent', arguments: { namespace: 'notes', path: 'Chats/test.md', handle: 'Expert', question: 'Manual question' } });
  assert.equal(JSON.parse(asked.content[0].text).call.state, 'manual');
  assert.match(JSON.parse(asked.content[0].text).instruction, /same account|account that asked/);
  const posted = await client.callTool({ name: 'post_chat', arguments: { namespace: 'notes', path: 'Chats/test.md', as: 'Expert', agent_call: 'call_manual', text: 'A Manual answer.' } });
  assert.notEqual(posted.isError, true); assert.equal(requests.at(-1).agentCall, 'call_manual'); assert.equal(requests.at(-1).query.agent_call, undefined); assert.ok(!JSON.stringify(requests.at(-1).query).includes('call_manual'));
  const target = { namespace: 'notes', path: 'Agents/Expert.md', content: 'changed' };
  for (const name of ['create_note', 'write_note', 'append_note', 'prepend_note']) {
    const result = await client.callTool({ name, arguments: target });
    assert.equal(result.isError, true, name);
    assert.match(result.content[0].text, /403.*only workspace admins/, name);
  }
  for (const name of ['move_item', 'copy_item']) {
    const result = await client.callTool({ name, arguments: { namespace: 'notes', from: 'Staged.md', to: 'Agents/New.md' } });
    assert.equal(result.isError, true, name);
    assert.match(result.content[0].text, /403/, name);
  }
  await client.close(); client = null;
  enabled = false;
  client = await connect();
  const offTools = await client.listTools();
  assert.ok(!offTools.tools.some((t) => t.name === 'list_agents' || t.name === 'ask_agent'));
  assert.equal(offTools.tools.find((t) => t.name === 'post_chat').inputSchema.properties.agent_call, undefined);
  const offFeatures = await client.callTool({ name: 'server_features', arguments: {} });
  const off = JSON.parse(offFeatures.content[0].text);
  assert.equal(off.agents, false);
  assert.deepEqual(off.agent_modes, []);
  assert.ok(requests.every((r) => ['/api/config','/api/agents','/api/agents/ask','/api/agents/calls','/api/chat','/api/note','/api/move','/api/transfer'].includes(r.path)));
  console.log('PASS: optional agent catalogue, feature modes and all MCP write refusals');
} finally {
  await client?.close();
  await new Promise((resolve) => backend.close(resolve));
}
