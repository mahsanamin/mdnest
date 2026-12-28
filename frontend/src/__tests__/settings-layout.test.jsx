// @vitest-environment jsdom
// The Settings dialog's grouped section list: which sections each kind of
// account and server gets, keyboard movement, and that switching sections
// keeps what was typed.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { settingsSections, pickSection, stepSection } from '../settingsSections.js';

const api = vi.hoisted(() => ({ status: vi.fn(async () => ({})) }));
vi.mock('../api.js', () => ({
  changePassword: vi.fn(), listTokens: vi.fn(async () => []), createToken: vi.fn(), revokeToken: vi.fn(),
  restartServer: vi.fn(), readBootId: vi.fn(), waitForRestart: vi.fn(),
  getWorkspaceStatus: api.status, getMyGitBackup: vi.fn(async () => ({ namespace: 'me@example.test' })), saveMyGitBackup: vi.fn(), turnOffMyGitBackup: vi.fn(),
}));
vi.mock('../components/AdminGit.jsx', () => ({ SyncState: () => null, RepoFields: () => null, repoPayload: (v) => v }));

const { default: Settings } = await import('../components/Settings.jsx');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ids = (groups) => groups.map((g) => [g.id, g.items.map((i) => i.id)]);

describe('settingsSections', () => {
  it('a normal user on a plain server gets account and connect sections only', () => {
    expect(ids(settingsSections({}))).toEqual([
      ['account', ['appearance', 'password', 'tokens']],
      ['connect', ['cli', 'mcp', 'api']],
    ]);
  });
  it('a superadmin with every feature on gets every section, Server last', () => {
    expect(ids(settingsSections({ personal: true, pages: true, agents: true, canRestart: true }))).toEqual([
      ['account', ['appearance', 'password', 'tokens', 'personal']],
      ['connect', ['cli', 'mcp', 'api']],
      ['namespace', ['pages', 'agents']],
      ['admin', ['server']],
    ]);
  });
  it('a Firebase or SSO account has no Password section', () => {
    expect(settingsSections({ passwordEnabled: false })[0].items.map((i) => i.id)).toEqual(['appearance', 'tokens']);
  });
  it('keeps the labels the CLI and the docs point people to', () => {
    const labels = settingsSections({ canRestart: true }).flatMap((g) => g.items.map((i) => i.label));
    expect(labels).toEqual(expect.arrayContaining(['API Tokens', 'CLI', 'Server']));
  });
  it('picks the wanted section when it exists, else the first', () => {
    const groups = settingsSections({});
    expect(pickSection(groups, 'cli')).toBe('cli');
    expect(pickSection(groups, 'server')).toBe('appearance');
  });
  it('arrow keys move through every section and wrap around', () => {
    const groups = settingsSections({});
    expect(stepSection(groups, 'tokens', 'ArrowDown')).toBe('cli');
    expect(stepSection(groups, 'api', 'ArrowDown')).toBe('appearance');
    expect(stepSection(groups, 'appearance', 'ArrowUp')).toBe('api');
    expect(stepSection(groups, 'mcp', 'Home')).toBe('appearance');
    expect(stepSection(groups, 'mcp', 'End')).toBe('api');
    expect(stepSection(groups, 'mcp', 'a')).toBe('mcp');
  });
});

describe('Settings dialog', () => {
  let host, root;
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const tab = (text) => [...host.querySelectorAll('[role=tab]')].find((b) => b.textContent === text);
  const visiblePane = () => host.querySelector('[role=tabpanel]:not([hidden])');
  const type = (input, value) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('opens on Appearance, with the sections grouped and marked up as tabs', async () => {
    await act(async () => { root.render(<Settings onClose={() => {}} canRestart namespace="alpha" pages={{ enabled: true }} />); });
    expect(tab('Appearance').getAttribute('aria-selected')).toBe('true');
    expect(visiblePane().id).toBe('settings-pane-appearance');
    expect([...host.querySelectorAll('.settings-group-title')].map((g) => g.textContent))
      .toEqual(['Your account', 'Connect apps', 'This namespacealpha', 'AdminSuperadmin only']);
  });

  it('opens on the section it was asked for', async () => {
    await act(async () => { root.render(<Settings onClose={() => {}} initialSection="cli" />); });
    expect(visiblePane().id).toBe('settings-pane-cli');
  });

  it('keeps a half-typed token name and password when switching sections', async () => {
    await act(async () => { root.render(<Settings onClose={() => {}} />); });
    await act(async () => { tab('API Tokens').click(); });
    await act(async () => { type(host.querySelector('.token-create-row input'), 'my-laptop'); });
    await act(async () => { tab('Password').click(); });
    await act(async () => { type(host.querySelector('#settings-current-password'), 'secret1'); });
    await act(async () => { tab('CLI').click(); });
    await act(async () => { tab('API Tokens').click(); });
    expect(host.querySelector('.token-create-row input').value).toBe('my-laptop');
    await act(async () => { tab('Password').click(); });
    expect(host.querySelector('#settings-current-password').value).toBe('secret1');
  });

  it('a token made in the CLI section shows under API Tokens (T-099)', async () => {
    const { listTokens, createToken } = await import('../api.js');
    const tokens = [];
    listTokens.mockImplementation(async () => tokens.slice());
    createToken.mockImplementation(async (name) => { tokens.push({ id: 1, name, created_at: '2026-12-26T00:00:00Z' }); return { token: 'mdnest_x', id: 1, name }; });
    await act(async () => { root.render(<Settings onClose={() => {}} />); });
    await act(async () => { tab('API Tokens').click(); });
    expect(host.textContent).toContain('No tokens yet');
    await act(async () => { tab('CLI').click(); });
    await act(async () => { [...host.querySelectorAll('button')].find((b) => /Create a token/.test(b.textContent)).click(); });
    await act(async () => { tab('API Tokens').click(); });
    const pane = host.querySelector('#settings-pane-tokens');
    expect(pane.textContent).not.toContain('No tokens yet');
    expect(pane.textContent).toContain('CLI ');
    listTokens.mockImplementation(async () => []);
    createToken.mockReset();
  });

  it('the CLI examples use the open namespace (T-102)', async () => {
    await act(async () => { root.render(<Settings namespace="engineering" onClose={() => {}} />); });
    await act(async () => { tab('CLI').click(); });
    const text = host.querySelector('#settings-pane-cli').textContent;
    expect(text).toContain('mdnest read engineering/todo.md');
    expect(text).toContain('mdnest append engineering/log.md -');
    expect(text).not.toContain('notes/todo.md');
  });

  it('the MCP steps start from nothing (T-100)', async () => {
    await act(async () => { root.render(<Settings onClose={() => {}} />); });
    await act(async () => { tab('MCP').click(); });
    const pane = host.querySelector('#settings-pane-mcp');
    const text = pane.textContent;
    expect(text).toContain('Node.js');
    expect(text).toMatch(/git clone (--depth 1 )?https:\/\/github.com\/mahsanamin\/mdnest.git/);
    expect(text).not.toContain('/path/to/mdnest');
    expect(text).toMatch(/mdnest agent install/);
    // the clone comes before the install
    expect(text.indexOf('git clone')).toBeLessThan(text.indexOf('npm install'));
  });

  it('the MCP section jumps to API Tokens', async () => {
    await act(async () => { root.render(<Settings onClose={() => {}} />); });
    await act(async () => { tab('MCP').click(); });
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Go to API Tokens').click(); });
    expect(visiblePane().id).toBe('settings-pane-tokens');
  });

  it('arrow keys move the selection and Escape closes', async () => {
    const onClose = vi.fn();
    await act(async () => { root.render(<Settings onClose={onClose} />); });
    const list = host.querySelector('[role=tablist]');
    await act(async () => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(tab('Password').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tab('Password'));
    await act(async () => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows Personal namespace only where namespaces are kept in git', async () => {
    await act(async () => { root.render(<Settings onClose={() => {}} />); });
    expect(tab('Personal namespace')).toBeUndefined();
    api.status.mockResolvedValueOnce({ mirroring: true, encryption: true });
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => { root.render(<Settings onClose={() => {}} />); });
    expect(tab('Personal namespace')).toBeDefined();
  });
});
