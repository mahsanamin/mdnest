// @vitest-environment jsdom
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import NameDialog from '../components/NameDialog.jsx';
import { newItemPath, renamedTo, nodeAt, takenMessage } from '../itemNames.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const input = () => host.querySelector('input');
const type = (value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input(), value);
  input().dispatchEvent(new Event('input', { bubbles: true }));
});
const submit = () => act(async () => { host.querySelector('form').requestSubmit(); });
const show = (props) => act(async () => {
  root.render(<NameDialog title="New note" what="note" where="notes:/Trips/" confirmLabel="Create note" onSubmit={async () => {}} onClose={() => {}} {...props} />);
});

describe('NameDialog', () => {
  it('has the cursor in the box and says where the note goes', async () => {
    await show();
    expect(document.activeElement).toBe(input());
    expect(host.textContent).toContain('notes:/Trips/');
  });
  it('sends the typed name, and nothing for an empty one', async () => {
    const onSubmit = vi.fn(async () => {});
    await show({ onSubmit });
    await submit();
    await type('   ');
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    await type(' Trip plan ');
    await submit();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('Trip plan');
  });
  it('a failure shows next to the box, keeps the name, and typing clears it', async () => {
    await show({ onSubmit: async () => { throw new Error('No access here.'); } });
    await type('Trip plan');
    await submit();
    expect(host.querySelector('[role=alert]').textContent).toBe('No access here.');
    expect(input().value).toBe('Trip plan');
    await type('Trip plan 2');
    expect(host.querySelector('[role=alert]')).toBeNull();
  });
  it('a rename starts with the name selected, without its extension', async () => {
    await show({ initial: 'Trip.plan.md' });
    expect(input().value).toBe('Trip.plan.md');
    await show({ initial: 'Trip.md' });
    expect([input().selectionStart, input().selectionEnd]).toEqual([0, 4]);
  });
});

describe('the path a typed name becomes', () => {
  it('adds the right extension once, in the chosen folder', () => {
    expect(newItemPath('note', 'Trips/', 'Plan')).toBe('Trips/Plan.md');
    expect(newItemPath('note', '', '/Plan.md')).toBe('Plan.md');
    expect(newItemPath('drawing', '', 'Map')).toBe('Map.excalidraw.md');
    expect(newItemPath('tasks', 'A/', 'Sprint')).toBe('A/Sprint.tasks.md');
    expect(newItemPath('folder', 'A/', 'B/')).toBe('A/B');
    expect(newItemPath('chat', 'A/', 'Release room')).toBe('A/release-room.md');
    expect(() => newItemPath('note', '', '/')).toThrow('Type a name.');
  });
  it('a rename keeps the extension when none was typed', () => {
    expect(renamedTo('a.md', 'b')).toBe('b.md');
    expect(renamedTo('a.md', 'b.txt')).toBe('b.txt');
    expect(renamedTo('Trips', 'Travel', true)).toBe('Travel');
  });
});

describe('a taken name', () => {
  const tree = [{ name: 'Trips', type: 'folder', path: 'Trips', children: [{ name: 'Plan.md', type: 'file', path: 'Trips/Plan.md' }] }];
  it('is found in the tree', () => {
    expect(nodeAt(tree, 'Trips/Plan.md').name).toBe('Plan.md');
    expect(nodeAt(tree, 'Trips/Other.md')).toBeNull();
    expect(nodeAt(tree, 'Plan.md')).toBeNull();
  });
  it('gives one message, in the words that were typed', () => {
    expect(takenMessage('note', 'Trip plan')).toBe('A note called Trip plan already exists here.');
    expect(takenMessage('note', 'Trip plan.md')).toBe('A note called Trip plan already exists here.');
    expect(takenMessage('note', 'Trips/Plan')).toBe('A note called Plan already exists in that folder.');
    expect(takenMessage('folder', 'Trips/', tree[0])).toBe('A folder called Trips already exists here.');
    expect(takenMessage('note', 'Trips', tree[0])).toBe('A folder called Trips already exists here.');
  });
});
