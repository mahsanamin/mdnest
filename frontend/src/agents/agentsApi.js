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

export async function askSelection(ns, path, handle, selection, heading, question) {
  const res = await request(`/agents/selection?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&handle=${encodeURIComponent(handle)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selection, heading, question }) });
  if (!res.ok) { const body = await res.json().catch(() => ({})); throw new Error(body.error || 'Could not ask about this selection.'); }
  return res.json();
}

export async function listAgents(ns) {
  const res = await request(`/agents?ns=${encodeURIComponent(ns)}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('Could not load agents. Try Refresh.');
  return res.json();
}
