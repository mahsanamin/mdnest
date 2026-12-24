import { roomSources } from './chat.js';

// The history is the shared record. A discard changes this view without
// deleting messages. Keys keep note paths, URLs and plain summaries distinct.
function references(line, ns) {
  const refs = roomSources(line, ns).map(path => ({ key: 'note:' + path, path, title: path.split('/').pop() }));
  const links = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"\]]+)/gi;
  for (const [, label, markdown, bare] of line.matchAll(links)) {
    const href = markdown || bare.replace(/[.,;:!?]+$/, '');
    try {
      const url = new URL(href);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
      refs.push({ key: 'url:' + url.href, href: url.href, title: label || href, host: url.hostname });
    } catch { /* malformed links stay in the original message */ }
  }
  return refs;
}

export function sessionWork(messages, ns) {
  const outcomes = new Map();
  const links = new Map();
  const drafts = [];
  for (const msg of messages) {
    const source = { n: msg.n, author: msg.author, time: msg.time };
    if (msg.meta?.decisionDraft) drafts.push({ ...source, title: msg.text.replace(/^#+\s*/, '').split('\n')[0] || 'Untitled draft' });
    let fence = '';
    for (const line of (msg.text || '').split(/\r?\n/)) {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = '';
        continue;
      }
      if (fence) continue;
      const report = /^(Work outcome|Work discarded|Decision(?=:\s*\[\[)):\s*(.+)$/i.exec(line);
      const text = (report?.[2] || line).trim();
      if (!text) continue;
      const refs = references(text, ns);
      if (report && !refs.length) refs.push({ key: 'text:' + text, title: text });
      for (const ref of refs) {
        const item = { ...source, ...ref };
        if (!report) {
          if (!outcomes.has(ref.key)) links.set(ref.key, item);
          continue;
        }
        outcomes.delete(ref.key);
        links.delete(ref.key);
        if (report[1].toLowerCase() !== 'work discarded') outcomes.set(ref.key, item);
      }
    }
  }
  return { outcomes: [...outcomes.values()].reverse(), links: [...links.values()].reverse(), drafts: drafts.reverse() };
}
