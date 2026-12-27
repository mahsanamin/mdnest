// @vitest-environment jsdom
// T-218: Enter must not delete a note for good. A question about something that
// is deleted or lost opens with Cancel selected.
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const show = (facts, props) => act(async () => {
  root.render(<ConfirmDialog title="Sure?" load={async () => facts} confirmLabel="Do it" lostLabel="Do it for good" onConfirm={vi.fn()} onClose={() => {}} {...props} />);
});
const selected = () => document.activeElement.textContent;

it('selects Cancel when something is deleted', async () => {
  await show({ lines: ['It can be brought back.'] }, { danger: true });
  expect(selected()).toBe('Cancel');
});
it('selects Cancel when text is lost, also when nothing is deleted', async () => {
  await show({ lines: ['Your text is gone.'], lost: true });
  expect(selected()).toBe('Cancel');
});
it('selects Cancel again when the answer changed and it asks a second time', async () => {
  const load = vi.fn().mockResolvedValueOnce({ lines: ['a'] }).mockResolvedValue({ lines: ['b'], lost: true });
  const onConfirm = vi.fn();
  await show(null, { load, onConfirm, danger: true });
  await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Do it').click(); });
  expect(host.textContent).toContain('This changed a moment ago');
  expect(onConfirm).not.toHaveBeenCalled();
  expect(selected()).toBe('Cancel');
});
it('selects the action when nothing is lost', async () => {
  await show({ lines: ['The text you have now is in the history.'] });
  expect(selected()).toBe('Do it');
});
