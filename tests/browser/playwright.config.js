// Playwright config for mdnest browser E2E.
// The stack is booted by tests/e2e-browser.sh (full frontend+backend in Docker);
// this config just points the browser at it via MDNEST_BASE_URL. No webServer
// block — we don't want Playwright to start anything itself.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  // Everything a run writes goes OUTSIDE testDir. Playwright walks testDir for
  // specs (testIgnore filters afterwards, it does not stop the walk), so with
  // shards one process listing test-results/ while another recreated its own
  // output folder there crashed with ENOENT before running a single test.
  outputDir: '../browser-results/default',
  timeout: 45_000,
  expect: { timeout: 12_000 },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.MDNEST_BASE_URL || 'http://127.0.0.1:8080',
    headless: true,
    // Pin the emulated OS theme. mdnest's default is "auto", which follows
    // prefers-color-scheme, and Playwright's default emulation is LIGHT — so
    // without this every existing spec would silently start running against
    // the light palette the moment themes landed. Specs that care about a
    // theme set it themselves with page.emulateMedia().
    colorScheme: 'dark',
    // Grant clipboard access so the Settings copy-button test can use the
    // async Clipboard API (127.0.0.1 is a secure context) without a prompt.
    permissions: ['clipboard-read', 'clipboard-write'],
    // Notes First is the default once the server turns it on, and this stack
    // turns it on. Most specs cover the classic layout, which a person picks
    // in Settings (kept in this key), so every context starts with that
    // choice made. The Notes First specs open /?notesFirst=1, which wins.
    storageState: {
      cookies: [],
      origins: [{
        origin: new URL(process.env.MDNEST_BASE_URL || 'http://127.0.0.1:8080').origin,
        localStorage: [{ name: 'mdnest_notes_first:null', value: '0' }],
      }],
    },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
