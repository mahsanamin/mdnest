// @vitest-environment jsdom
// Settings > MCP lists the tools the MCP server really has. It once listed nine
// of over sixty, so chats, tasks and comments looked impossible for an assistant.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../api.js', () => ({
  changePassword: vi.fn(), listTokens: vi.fn(async () => []), createToken: vi.fn(), revokeToken: vi.fn(),
  restartServer: vi.fn(), readBootId: vi.fn(), waitForRestart: vi.fn(),
  getWorkspaceStatus: vi.fn(async () => ({})), getMyGitBackup: vi.fn(async () => ({})), saveMyGitBackup: vi.fn(), turnOffMyGitBackup: vi.fn(),
}));
vi.mock('../components/AdminGit.jsx', () => ({ SyncState: () => null, RepoFields: () => null, repoPayload: (v) => v }));
const { default: Settings } = await import('../components/Settings.jsx');
const { MCP_TOOL_GROUPS } = await import('../mcpTools.js');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// name -> the first feature its registration checks ('' when it checks none).
function serverTools() {
  const source = readFileSync(resolve(process.cwd(), '../mcp-server/index.js'), 'utf8');
  const tools = new Map();
  let block = '';
  for (const m of source.matchAll(/^if \(features\.(\w+)\) \{$|^\}$|^( *)(?:if \(features\.(\w+)[^\n]*\) )?server\.tool\(\s*['"](\w+)['"]/gm)) {
    if (m[4]) tools.set(m[4], m[3] || (m[2] ? block : ''));
    else block = m[1] || '';
  }
  return tools;
}

let root;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

describe('Settings, MCP: available tools', () => {
  it('shows every tool of the MCP server, and which feature it needs', async () => {
    const tools = serverTools();
    expect(tools.size).toBeGreaterThan(50);
    const listed = new Map(MCP_TOOL_GROUPS.flatMap((g) => g.tools.map((t) => [t, g.feature || ''])));
    expect(Object.fromEntries([...listed].sort())).toEqual(Object.fromEntries([...tools].sort()));

    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root.render(<Settings onClose={() => {}} initialSection="mcp" />));
    const shown = [...document.querySelectorAll('.settings-tool code')].map((el) => el.textContent);
    expect(shown.sort()).toEqual([...tools.keys()].sort());
    const text = document.querySelector('.settings-tool-list').textContent;
    for (const word of ['Chats', 'Comments', 'Tasks', 'Pages', 'Slides', 'Drawings']) expect(text).toContain(word);
    expect(text).toContain('Needs the task board');
  });
});
