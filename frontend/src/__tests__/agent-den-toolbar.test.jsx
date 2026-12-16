// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Toolbar from '../components/Toolbar.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const panelButtons = [{ id: 'stickies', label: 'Stickies', title: 'Stickies', onClick: () => {} }];
const render = (props) => act(async () => root.render(<Toolbar currentPath="note.md" panelButtons={panelButtons} onChangePassword={() => {}} {...props} />));
const den = () => host.querySelector('[data-testid="toolbar-agent-den"]');

it('renders Agent Den only with Agents on and a workspace selected', async () => {
  await render({});
  expect(den()).toBeNull();
  await render({ onOpenAgents: () => {}, agentsNamespace: null });
  expect(den()).toBeNull();
  await render({ onOpenAgents: null, agentsNamespace: 'notes' });
  expect(den()).toBeNull();
  host.querySelector('.toolbar-more-btn').click();
  await act(async () => {});
  expect(host.querySelector('[data-testid="more-agent-den"]')).toBeNull();
});

it('names the action, explains the workspace, and sits just before the panel group', async () => {
  const open = vi.fn();
  await render({ onOpenAgents: open, agentsNamespace: 'team notes' });
  const button = den();
  expect(button.getAttribute('aria-label')).toBe('Agent Den');
  expect(button.getAttribute('title')).toBe('Agents in team notes');
  expect(button.textContent).toBe('Agent Den');
  expect(button.querySelector('svg.agent-den-icon')).not.toBeNull();
  expect(button.getAttribute('aria-pressed')).toBeNull();
  expect(button.nextElementSibling.classList.contains('toolbar-panel-group')).toBe(true);
  button.click();
  expect(open).toHaveBeenCalledOnce();
});

it('offers the same labelled entry in the overflow menu and returns focus to the menu button', async () => {
  const open = vi.fn();
  await render({ onOpenAgents: open, agentsNamespace: 'notes' });
  const more = host.querySelector('.toolbar-more-btn');
  more.click();
  await act(async () => {});
  const item = host.querySelector('[data-testid="more-agent-den"]');
  expect(item.getAttribute('role')).toBe('menuitem');
  expect(item.textContent).toBe('Agent Den');
  expect(item.getAttribute('title')).toBe('Agents in notes');
  expect(item.querySelector('svg.agent-den-icon')).not.toBeNull();
  await act(async () => item.click());
  expect(open).toHaveBeenCalledOnce();
  expect(host.querySelector('.toolbar-more-menu')).toBeNull();
  expect(document.activeElement).toBe(more);
});

it('the icon is original inline SVG with theme-class fills and no raw colours', async () => {
  await render({ onOpenAgents: () => {}, agentsNamespace: 'notes' });
  const svg = den().querySelector('svg');
  expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
  expect(svg.getAttribute('aria-hidden')).toBe('true');
  expect(svg.querySelectorAll('.agent-den-face')).toHaveLength(2);
  expect(svg.querySelector('.agent-den-nest')).not.toBeNull();
  expect(svg.outerHTML).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|<image|href=/i);
});
