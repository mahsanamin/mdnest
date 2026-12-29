import { useState } from 'react';
import { createPortal } from 'react-dom';
import ConfirmDialog from './ConfirmDialog.jsx';

export const permLabel = (permission) => (permission === 'write' ? 'Can edit' : 'Can view');

const place = ({ namespace, path }) => (!path || path === '/' ? `everything in ${namespace}` : `${namespace}/${path.replace(/^\/+/, '')}`);

// What one person or group may do: a list to choose from. It was a button that
// flipped on one click, which looked like a label (T-217).
export function PermSelect({ permission, who, onChange }) {
  return (
    <select
      className={`share-perm-select ${permission}`}
      value={permission}
      aria-label={`Access of ${who}`}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="write">{permLabel('write')}</option>
      <option value="read">{permLabel('read')}</option>
    </select>
  );
}

// Asks before access is removed. Cancel has the focus, so Enter removes
// nothing. Returns [ask, dialog]: ask({ who, namespace, path, permission,
// remove }). The dialog is drawn on the page itself, over whatever asked.
// Taking somebody out of a group asks with the same box: ask(fromGroup(...)).
export function useAskRemoveAccess() {
  const [asked, setAsked] = useState(null);
  const dialog = asked && createPortal((
    <ConfirmDialog
      title={asked.title || 'Remove this access?'}
      load={async () => ({
        lines: asked.lines || [
          `${asked.who} loses “${permLabel(asked.permission)}” on ${place(asked)}.`,
          'Access from a group or from a folder above it stays.',
        ],
      })}
      confirmLabel={asked.confirmLabel || 'Remove access'}
      busyLabel="Removing…"
      danger
      onConfirm={async () => { await asked.remove(); setAsked(null); }}
      onClose={() => setAsked(null)}
    />
  ), document.body);
  return [setAsked, dialog];
}

// The question before a member is taken out of a group (T-241). It was one
// click on the x, and with it went every access the group gives. `who` starts
// the sentence: a person's name, or "Everyone in the company sign-in group X".
export const fromGroup = (who, group, remove) => ({
  title: 'Remove from this group?',
  lines: [
    `${who} is taken out of ${group} and loses the access that group gives.`,
    'Access given to them directly, or through another group, stays.',
  ],
  confirmLabel: 'Remove from group',
  remove,
});
