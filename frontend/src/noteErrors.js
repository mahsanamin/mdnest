// What to tell someone when a note or a link cannot be opened. Opening used to
// fail silently: a link to a workspace you are not in landed on your last
// note, and a note that could not be read left an empty editor.

export function noteOpenError(e, ns, path) {
  const name = path || 'This note';
  if (e && e.name === 'PermissionError') {
    return `You don't have access to ${name} in ${ns}.`;
  }
  if (e && e.status === 404) {
    return `${name} was not found in ${ns}. It may have been moved or deleted.`;
  }
  if (e && e.status === 413) {
    return `${name} is too large to open in mdnest (over 10 MB).`;
  }
  return `Could not open ${name}.`;
}

// What the person in a note reads when someone renamed or moved it and their
// screen went along. `by` is empty when it was their own other tab.
export function movedText(from, to, by) {
  const cut = (p) => [p.split('/').slice(0, -1).join('/'), p.split('/').pop()];
  const [fromDir, fromName] = cut(from);
  const [toDir, toName] = cut(to);
  const who = by ? ` by ${by}` : '';
  if (fromDir === toDir) return `Renamed to ${toName}${who}`;
  if (fromName === toName) return `Moved to ${toDir || 'the top folder'}${who}`;
  return `Moved to ${to}${who}`;
}

export function workspaceLinkError(ns) {
  return `You don't have access to the workspace "${ns}", or it does not exist.`;
}
