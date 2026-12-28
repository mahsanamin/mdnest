import { JOB_PRESETS, SOFTWARE_TEAM } from './chatRoles.js';
import { fetchSavedAgents, savePreferences } from './api.js';

// The agents a person picks from under Add agent (Notes First): their own and
// the built-in ones, in their order. Saved as the saved_agents preference: a
// JSON array of { id, hidden } for a built-in one and { id, name, job, hidden }
// for an own one. What is not in the array was never moved or hidden.
export const MAX_OWN_AGENTS = 50;
export const MAX_JOB = 2000;
const BUILT_IN = [...JOB_PRESETS, ...SOFTWARE_TEAM].map(({ id, label, name, job }) => ({ id, label, name, job }));

export function parseSavedAgents(value) {
  let saved = [];
  try { saved = JSON.parse(value || '[]'); } catch { /* unreadable: the built-in ones */ }
  const seen = new Set();
  const list = [];
  for (const a of Array.isArray(saved) ? saved : []) {
    if (!a || typeof a.id !== 'string' || seen.has(a.id)) continue;
    const builtIn = BUILT_IN.find((b) => b.id === a.id);
    if (!builtIn && !(a.id.startsWith('own-') && typeof a.name === 'string' && typeof a.job === 'string')) continue;
    seen.add(a.id);
    list.push(builtIn ? { ...builtIn, hidden: !!a.hidden } : { id: a.id, label: a.name, name: a.name, job: a.job, own: true, hidden: !!a.hidden });
  }
  return [...list, ...BUILT_IN.filter((b) => !seen.has(b.id)).map((b) => ({ ...b, hidden: false }))];
}

export function serializeSavedAgents(list) {
  return JSON.stringify(list.map(({ id, name, job, own, hidden }) => ({ id, ...(own && { name, job }), ...(hidden && { hidden }) })));
}

// Each change takes the newest list and returns the next one.
export const saveAgent = ({ id, name, job }) => (list) => {
  if (list.some((a) => a.own && a.id === id)) return list.map((a) => (a.id === id ? { ...a, label: name, name, job } : a));
  if (list.filter((a) => a.own).length >= MAX_OWN_AGENTS) throw new Error(`You can save up to ${MAX_OWN_AGENTS} agents. Delete one first.`);
  return [{ id, label: name, name, job, own: true, hidden: false }, ...list];
};
export const hideAgent = (id, hidden) => (list) => list.map((a) => (a.id === id ? { ...a, hidden } : a));
export const deleteAgent = (id) => (list) => list.filter((a) => a.id !== id || !a.own);
// Puts an agent in the place of another one. The rest close up around it.
export const moveAgent = (id, to) => (list) => {
  const from = list.findIndex((a) => a.id === id);
  const target = list.findIndex((a) => a.id === to);
  if (from < 0 || target < 0 || from === target) return list;
  const next = list.filter((a) => a.id !== id);
  next.splice(target, 0, list[from]);
  return next;
};
export const newAgentId = () => 'own-' + Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

export async function loadSavedAgents() {
  return parseSavedAgents(await fetchSavedAgents());
}
// The list is saved whole, so it is read again first: a change made in another
// tab since then stays.
export async function changeSavedAgents(change) {
  const next = change(await loadSavedAgents());
  await savePreferences({ saved_agents: serializeSavedAgents(next) });
  return next;
}
