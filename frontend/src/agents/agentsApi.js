import { request } from '../api.js';

export async function saveAgent(ns, path, content, etag) {
  const res = await request(`/agents?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, { method: etag ? 'PUT' : 'POST', headers: etag ? { 'If-Match': etag } : {}, body: content });
  if (!res.ok) { const body = await res.json().catch(() => ({})); throw new Error(body.error || 'Could not save agent.'); }
  return res.json();
}

export async function askAgent(ns, path, handle, question) {
  const res = await request(`/agents/ask?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&handle=${encodeURIComponent(handle)}`, { method: 'POST', body: question });
  if (!res.ok) { const body = await res.json().catch(() => ({})); throw new Error(body.error || 'Could not ask the agent.'); }
  return res.json();
}

export async function selectionAudience(ns, path, handle) {
  const query = new URLSearchParams({ ns, path, handle });
  const res = await request(`/agents/selection-audience?${query}`, { method: 'POST' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(body.accounts)) throw new Error(body.error || 'Could not check who can read this question.');
  return body.accounts;
}

export async function askSelection(ns, path, handle, selection, heading, question, accounts) {
  const res = await request(`/agents/selection?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&handle=${encodeURIComponent(handle)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selection, heading, question, accounts }) });
  if (!res.ok) { const body = await res.json().catch(() => ({})); throw new Error(body.error || 'Could not ask about this selection.'); }
  return res.json();
}

export async function listAgents(ns) {
  const res = await request(`/agents?ns=${encodeURIComponent(ns)}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('Could not load agents. Try Refresh.');
  return res.json();
}

// Test: one fixed question to a saved agent, admins only, posted in no chat.
async function testResult(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'Could not test the agent.');
  return body;
}
export const startAgentTest = async (ns, handle) => testResult(await request(`/agents/test?ns=${encodeURIComponent(ns)}&handle=${encodeURIComponent(handle)}`, { method: 'POST' }));
export const readAgentTest = async (ns, id) => testResult(await request(`/agents/test?ns=${encodeURIComponent(ns)}&id=${encodeURIComponent(id)}`, { cache: 'no-store' }));

// Opens the caller's own ask-chat with an agent, creating it when needed.
// path is the chat the person came from.
export async function openAskChat(ns, path, handle) {
  const res = await request(`/agents/ask-chat?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&handle=${encodeURIComponent(handle)}`, { method: 'POST' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'Could not open the chat.');
  return body.chat;
}
