// @vitest-environment jsdom
// T-091: a sticky or a comment with something in it is not deleted by one click.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const api = vi.hoisted(() => ({ deleteComment: vi.fn() }));
vi.mock('../api.js', () => ({ deleteComment: api.deleteComment, createComment: vi.fn(), resolveComment: vi.fn(), editComment: vi.fn() }));
const { default: StickiesPanel } = await import('../components/StickiesPanel.jsx');
const { default: StickiesBoard } = await import('../components/StickiesBoard.jsx');
const { default: CommentSidebar } = await import('../components/CommentSidebar.jsx');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host, root;
beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  api.deleteComment.mockReset().mockResolvedValue({});
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const click = (el) => act(async () => { el.click(); });
const dialog = () => host.querySelector('[role=dialog]');
const inDialog = (text) => [...dialog().querySelectorAll('button')].find((b) => b.textContent === text);

const full = { id: 'a', title: 'Errands', body: '', color: 'yellow', items: [{ id: 'i', text: 'buy milk', done: false }] };
const empty = { id: 'b', title: '', body: ' ', color: 'yellow', items: [] };

describe.each([['side panel', StickiesPanel], ['full board', StickiesBoard]])('a sticky in the %s', (_, View) => {
  const show = async (card) => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<View stickies={[card]} onChange={onChange} onClose={() => {}} onCollapse={() => {}} onExpand={() => {}} loadState="ready" saveState="saved" />);
    });
    await click(host.querySelector('.sticky-delete'));
    return onChange;
  };
  it('with content asks first', async () => {
    const onChange = await show(full);
    expect(onChange).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain('“Errands” It has 1 to-do.');
    await click(inDialog('Cancel'));
    expect(dialog()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    await click(host.querySelector('.sticky-delete'));
    await click(inDialog('Delete'));
    expect(onChange).toHaveBeenCalledWith([]);
    expect(dialog()).toBeNull();
  });
  it('that is empty goes without a question', async () => {
    const onChange = await show(empty);
    expect(dialog()).toBeNull();
    expect(onChange).toHaveBeenCalledWith([]);
  });
});

describe('a comment', () => {
  const comments = [
    { id: 'c', author: 'mia', authorId: 1, body: 'Is it booked?', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'r', parentId: 'c', author: 'noah', authorId: 2, body: 'Yes', createdAt: '2026-01-02T00:00:00Z' },
  ];
  const onRefresh = vi.fn();
  const show = async () => {
    onRefresh.mockReset();
    await act(async () => {
      root.render(<CommentSidebar comments={comments} ns="alpha" currentPath="a.md" userInfo={{ id: 1, role: 'collaborator' }} onRefresh={onRefresh} onClose={() => {}} />);
    });
    await click(host.querySelector('.comment-actions .danger'));
  };
  it('asks first, naming the comment and its replies', async () => {
    await show();
    expect(api.deleteComment).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain('mia: “Is it booked?”');
    expect(dialog().textContent).toContain('The reply to it goes too.');
    await click(inDialog('Delete'));
    expect(api.deleteComment).toHaveBeenCalledWith('alpha', 'a.md', 'c');
    expect(onRefresh).toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });
  it('that could not be deleted says so', async () => {
    api.deleteComment.mockRejectedValue(new Error('Failed to delete comment'));
    await show();
    await click(inDialog('Delete'));
    expect(dialog().querySelector('[role=alert]').textContent).toBe('Failed to delete comment');
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
