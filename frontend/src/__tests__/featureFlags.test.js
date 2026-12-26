import { describe, it, expect } from 'vitest';
import { nextConfig, withSwitches } from '../featureFlags.js';

describe('an open tab follows feature switches', () => {
  const cfg = { version: '1', authMode: 'multi', chat: true, latestRelease: { version: '2' } };

  it('keeps the same object when nothing changed, so a poll renders nothing', () => {
    expect(nextConfig(cfg, { ...cfg, bootId: 'other' })).toBe(cfg);
  });

  it('takes the new config when a feature or the newest release changed', () => {
    for (const next of [{ ...cfg, taskBoard: true }, { ...cfg, chat: undefined }, { ...cfg, latestRelease: { version: '3' } },
      { ...cfg, excalidrawLibraries: ['https://a'] }]) {
      expect(nextConfig(cfg, next)).toBe(next);
    }
  });

  it('ignores the stand-in for a failed request, so an outage turns nothing off', () => {
    expect(nextConfig(cfg, { authMode: 'single' })).toBe(cfg);
    expect(nextConfig(cfg, undefined)).toBe(cfg);
  });

  it('applies the answer of the switch API at once', () => {
    const out = withSwitches(cfg, [{ key: 'chat', on: false }, { key: 'marp', on: true }]);
    expect(out).toEqual({ version: '1', authMode: 'multi', marp: true, latestRelease: { version: '2' } });
    expect(cfg.chat).toBe(true);
  });
});
