// @vitest-environment jsdom
// Every dialog has the same close button (an icon named "Close") and closes on
// Escape, except while it holds typed input that closing would throw away.
// The list below is every modal dialog in the app; a new dialog belongs here.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../api.js', async (importOriginal) => {
  const real = await importOriginal();
  // Every API call answers with an empty result, so the dialogs render
  // without a server.
  const stub = (name) => vi.fn(async () => (/^(list|getTree|getNoteHistory|getDeletedNotes|admin|getNamespacesDetail)/.test(name) ? [] : {}));
  return Object.fromEntries(Object.entries(real).map(([k, v]) => [k, typeof v === 'function' ? stub(k) : v]));
});
vi.mock('../components/ApprovalCard.jsx', () => ({ default: () => null }));

const { CloseButton, useEscapeToClose } = await import('../components/DialogClose.jsx');
const { default: Settings } = await import('../components/Settings.jsx');
const { default: ShareDialog } = await import('../components/ShareDialog.jsx');
const { default: PasteModal } = await import('../components/PasteModal.jsx');
const { default: NameDialog } = await import('../components/NameDialog.jsx');
const { default: ConfirmDialog } = await import('../components/ConfirmDialog.jsx');
const { default: DeletedNotesModal } = await import('../components/DeletedNotesModal.jsx');
const { default: MoveToModal } = await import('../components/MoveToModal.jsx');
const { default: AttributionModal } = await import('../components/AttributionModal.jsx');
const { default: ApprovalsPanel } = await import('../components/ApprovalsPanel.jsx');
const { default: ReleaseNotesModal } = await import('../components/ReleaseNotesModal.jsx');
const { default: HistoryModal } = await import('../components/HistoryModal.jsx');
const { default: NewDeckModal } = await import('../components/NewDeckModal.jsx');
const { default: BoardColumnsEditor } = await import('../components/BoardColumnsEditor.jsx');
const { default: TaskEditor } = await import('../components/TaskEditor.jsx');
const { default: FeaturesScreen } = await import('../components/FeaturesScreen.jsx');
const { ResetPasswordModal } = await import('../components/AdminPeople.jsx');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const board = { columns: [{ id: 'todo', title: 'To do', status: 'todo', done: false }] };
// [name, render(onClose)]
const DIALOGS = [
  ['Settings', (c) => <Settings onClose={c} />],
  ['Features', (c) => <FeaturesScreen config={{}} onSwitched={() => {}} onClose={c} />],
  ['Manage access', (c) => <ShareDialog namespace="notes" path="/a" onClose={c} />],
  ['Paste text as note', (c) => <PasteModal namespace="notes" folder="" onClose={c} onPasted={() => {}} />],
  ['New note', (c) => <NameDialog title="New note" where="notes:/" confirmLabel="Create note" onSubmit={async () => {}} onClose={c} />],
  ['Delete this note?', (c) => <ConfirmDialog title="Delete this note?" load={async () => ({ lines: ['x'] })} confirmLabel="Delete" onConfirm={async () => {}} onClose={c} />],
  ['Deleted notes', (c) => <DeletedNotesModal ns="notes" folder="" canWrite={() => true} onClose={c} onRestored={() => {}} />],
  ['Move to', (c) => <MoveToModal namespace="notes" source={{ path: '/a.md', type: 'file' }} onClose={c} onDone={() => {}} />],
  ['Authors', (c) => <AttributionModal ns="notes" path="/a.md" onClose={c} />],
  ['Agent approvals', (c) => <ApprovalsPanel approvals={[]} notices={[]} onClose={c} />],
  ["What's new", (c) => <ReleaseNotesModal release={{ version: '9.9.9', notes: 'x' }} runningVersion="1.0.0" onClose={c} onDismiss={() => {}} />],
  ['Version history', (c) => <HistoryModal ns="notes" path="/a.md" onClose={c} onRestored={() => {}} />],
  ['New slides', (c) => <NewDeckModal namespace="notes" dir="" onClose={c} onCreated={() => {}} />],
  ['Reset password', (c) => <ResetPasswordModal user={{ id: 1, username: 'nora' }} onClose={c} onDone={() => {}} />],
  ['Board settings', (c) => <BoardColumnsEditor board={board} onCancel={c} onSave={() => {}} />],
  ['New task', (c) => <TaskEditor board={board} onCancel={c} onSave={() => {}} />],
];

const escape = () => act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
const closeButtons = () => [...host.querySelectorAll('button')].filter((b) => b.getAttribute('aria-label') === 'Close');

describe('every dialog', () => {
  for (const [name, render] of DIALOGS) {
    it(`${name}: one button named "Close", which closes it, and Escape closes it`, async () => {
      const onClose = vi.fn();
      await act(async () => { root.render(render(onClose)); });
      expect(closeButtons()).toHaveLength(1);
      expect(closeButtons()[0].querySelector('svg')).not.toBeNull();
      await act(async () => { closeButtons()[0].click(); });
      expect(onClose).toHaveBeenCalledTimes(1);
      await escape();
      expect(onClose).toHaveBeenCalledTimes(2);
    });
  }
});

describe('Escape keeps typed input', () => {
  const type = (input, value) => {
    const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  it('Reset password: a typed password keeps it open', async () => {
    const onClose = vi.fn();
    await act(async () => { root.render(<ResetPasswordModal user={{ id: 1, username: 'nora' }} onClose={onClose} onDone={() => {}} />); });
    await act(async () => { type(host.querySelector('input[type=password]'), 'half'); });
    await escape();
    expect(onClose).not.toHaveBeenCalled();
  });
  it('a new task with a title keeps it open', async () => {
    const onClose = vi.fn();
    await act(async () => { root.render(<TaskEditor board={board} onCancel={onClose} onSave={() => {}} />); });
    await act(async () => { type(host.querySelector('input'), 'Write the docs'); });
    await escape();
    expect(onClose).not.toHaveBeenCalled();
  });
  it('Settings: a half-typed token name keeps it open', async () => {
    const onClose = vi.fn();
    await act(async () => { root.render(<Settings onClose={onClose} initialSection="tokens" />); });
    await act(async () => { type(host.querySelector('.token-create-row input'), 'my-laptop'); });
    await escape();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('useEscapeToClose', () => {
  function Dialog({ onClose, keep, children }) {
    useEscapeToClose(onClose, { keep });
    return <div>{children}<CloseButton onClick={onClose} /></div>;
  }
  it('closes only the dialog opened last', async () => {
    const outer = vi.fn(); const inner = vi.fn();
    await act(async () => { root.render(<Dialog onClose={outer}><Dialog onClose={inner} /></Dialog>); });
    // The inner dialog's effect runs first, so mount order is not open
    // order here; reopen the inner one to make it the newest.
    await act(async () => { root.render(<Dialog onClose={outer} />); });
    await act(async () => { root.render(<Dialog onClose={outer}><Dialog onClose={inner} /></Dialog>); });
    await escape();
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });
  it('leaves an Escape that a control inside already handled', async () => {
    const onClose = vi.fn();
    await act(async () => { root.render(<Dialog onClose={onClose} />); });
    await act(async () => {
      const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      e.preventDefault();
      document.dispatchEvent(e);
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
