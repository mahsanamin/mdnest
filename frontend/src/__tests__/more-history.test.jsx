// @vitest-environment jsdom
// T-219: the older versions of the open note are in the More menu, in both
// layouts. They were only in the right-click menu of the file list.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Toolbar from '../components/Toolbar.jsx';
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

for (const notesFirst of [true, false]) {
  it(`offers History in the More menu (${notesFirst ? 'Notes First' : 'classic'})`, async () => {
    const onHistory = vi.fn();
    const show = (props) => act(async () => root.render(
      <Toolbar notesFirst={notesFirst} currentPath="note.md" panelButtons={[]} panelIcons={{}} onChangePassword={() => {}} {...props} />));
    const openMenu = () => act(async () => { host.querySelector('[aria-label="More"]').click(); });
    const history = () => [...host.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.trim() === 'History');
    await show({ onHistory });
    await openMenu();
    await act(async () => { history().click(); });
    expect(onHistory).toHaveBeenCalledOnce();
    // Nothing to show the versions of.
    await show({ onHistory, currentPath: null });
    await openMenu();
    expect(history()).toBeUndefined();
  });
}
