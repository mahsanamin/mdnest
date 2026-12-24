// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import ReleaseNotesModal from '../components/ReleaseNotesModal.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); });

function show(release) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  act(() => root.render(<ReleaseNotesModal release={release} runningVersion="4.8.18" onClose={() => {}} onDismiss={() => {}} />));
  return host;
}

it('links to the What\'s New page for the running version, and keeps the GitHub link', () => {
  const el = show({ version: '4.8.20', name: 'v4.8.20', notes: '## Added\n- Something', url: 'https://github.com/mahsanamin/mdnest/releases/tag/v4.8.20' });
  const site = el.querySelector('[data-testid="release-whats-new"]');
  expect(site.getAttribute('href')).toBe('https://mdnest.dev/whats-new#from=4.8.18');
  expect(site.getAttribute('target')).toBe('_blank');
  // noreferrer: the site must not learn the address of the install.
  expect(site.getAttribute('rel')).toContain('noreferrer');
  expect(site.getAttribute('rel')).toContain('noopener');
  const github = [...el.querySelectorAll('a')].find((a) => a.textContent.includes('GitHub'));
  expect(github.getAttribute('href')).toBe('https://github.com/mahsanamin/mdnest/releases/tag/v4.8.20');
});

it('shows no What\'s New link for a release from a fork', () => {
  const el = show({ version: '9.0.0', notes: 'x', url: 'https://github.com/someone/mdnest/releases/tag/v9.0.0' });
  expect(el.querySelector('[data-testid="release-whats-new"]')).toBeNull();
  expect([...el.querySelectorAll('a')].some((a) => a.textContent.includes('GitHub'))).toBe(true);
});
