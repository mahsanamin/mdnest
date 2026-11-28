// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { mascots, mascotStates } from '../agents/mascots/index.js';

const directory = resolve(process.cwd(), 'src/agents/mascots');
const theme = readFileSync(resolve(process.cwd(), 'src/theme.css'), 'utf8');
const tokens = new Set([...theme.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]));

function parse(svg) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  return doc.documentElement;
}

describe('agent mascot drawing catalog', () => {
  it('contains twelve distinct drawings with names and personalities', () => {
    expect(mascots).toHaveLength(12);
    expect(new Set(mascots.map(m => m.id)).size).toBe(12);
    expect(readdirSync(directory).filter(name => name.endsWith('.svg')).sort())
      .toEqual(mascots.map(m => `${m.id}.svg`).sort());
    for (const mascot of mascots) {
      expect(mascot.id).toMatch(/^[a-z]+$/);
      expect(mascot.name.length).toBeGreaterThan(4);
      expect(mascot.personality).toMatch(/^[^\n]+\.$/);
      expect(typeof mascot.render).toBe('function');
    }
  });

  it('keeps each original SVG below 3 KB, with semantic theme colors only', () => {
    for (const mascot of mascots) {
      const source = readFileSync(resolve(directory, `${mascot.id}.svg`), 'utf8');
      expect(Buffer.byteLength(source)).toBeLessThan(3072);
      const root = parse(source);
      expect(root.getAttribute('viewBox')).toBe('0 0 96 96');
      for (const node of root.querySelectorAll('[fill], [stroke]')) {
        for (const attr of ['fill', 'stroke']) {
          const value = node.getAttribute(attr);
          if (value == null || value === 'none') continue;
          expect(value).toMatch(/^var\(--[\w-]+\)$/);
          const token = value.slice(4, -1);
          expect(token).not.toMatch(/^--ctp-/);
          expect(tokens.has(token), `${mascot.id}: ${token}`).toBe(true);
        }
      }
      expect(source).not.toMatch(/#[a-f\d]{3,8}\b|\brgba?\(|<script|<image|<use|\bhref=|\bon\w+=/i);
      expect(root.querySelectorAll('.mn-dot')).toHaveLength(3);
      expect(root.querySelector('style').textContent).toContain('@media(prefers-reduced-motion:reduce){.mn .mn-dot{animation:none}}');
    }
  });

  it('renders every state through the sanitizer, preserving its face and motion styles', () => {
    expect(mascotStates).toEqual(['idle', 'thinking', 'answering', 'could-not-answer']);
    for (const mascot of mascots) {
      const stateMarkup = new Set();
      for (const state of mascotStates) {
        const svg = mascot.render(state);
        const root = parse(svg);
        expect(root.getAttribute('data-state')).toBe(state);
        expect(root.getAttribute('aria-label')).toBe(`${mascot.name}, ${state.replaceAll('-', ' ')}`);
        expect(root.getAttribute('role')).toBe('img');
        expect(root.querySelector('title').textContent).toBe(mascot.name);
        expect(root.querySelector('desc').textContent).toBe(mascot.personality);
        expect(root.querySelectorAll('.mn-state')).toHaveLength(4);
        expect(root.querySelector('style').textContent).toContain('prefers-reduced-motion');
        const group = root.querySelector(`.mn-${state === 'could-not-answer' ? 'unsure' : state}`);
        expect(group.childElementCount).toBeGreaterThan(0);
        stateMarkup.add(group.innerHTML);
      }
      expect(stateMarkup.size).toBe(4);
    }
  });

  it('uses idle for unknown states without interpolating untrusted attributes', () => {
    for (const state of [undefined, null, '', 'error', '"><script>alert(1)</script>']) {
      expect(mascots[0].render(state)).toBe(mascots[0].render('idle'));
    }
  });

  it('keeps the standalone preview in sync with the drawings and theme', () => {
    const generator = resolve(process.cwd(), '../tests/agent-mascots-preview.mjs');
    expect(execFileSync(process.execPath, [generator, '--check'], { encoding: 'utf8' }))
      .toContain('Offline preview matches');
  });
});
