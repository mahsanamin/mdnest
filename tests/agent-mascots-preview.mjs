// Regenerate the checked-in offline contact sheet: node tests/agent-mascots-preview.mjs
// Viewing the HTML itself needs no command, server, network or build.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const drawings = new URL('frontend/src/agents/mascots/', root);
const order = ['owl', 'fox', 'hedgehog', 'octopus', 'blob', 'bookworm', 'moth', 'snail', 'bat', 'sprout', 'pebble', 'nestling'];
const states = ['idle', 'thinking', 'answering', 'could-not-answer'];
const labels = ['Idle', 'Thinking', 'Answering', 'Could not answer'];
const escape = text => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const catalog = await Promise.all(order.map(async id => {
  const source = await readFile(new URL(`${id}.svg`, drawings), 'utf8');
  return {
    id, source,
    name: source.match(/<title>([^<]+)<\/title>/)[1],
    personality: source.match(/<desc>([^<]+)<\/desc>/)[1],
  };
}));
const actualFiles = (await readdir(drawings)).filter(name => name.endsWith('.svg')).sort();
if (actualFiles.join() !== order.map(id => `${id}.svg`).sort().join()) throw new Error('Update the preview roster for the new drawing set.');
const mascotCSS = catalog[0].source.match(/<style>([\s\S]*?)<\/style>/)[1];
for (const mascot of catalog) {
  if (mascot.source.match(/<style>([\s\S]*?)<\/style>/)[1] !== mascotCSS) throw new Error(`State styles differ: ${mascot.id}`);
}
// Each comparison panel defines the complete token layer locally. Overriding just
// primitives would leave inherited semantic variables resolved to the outer theme.
const themeCSS = (await readFile(new URL('frontend/src/theme.css', root), 'utf8'))
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/[ \t]+$/gm, '')
  .replace(':root {', ':root, .theme-dark, .theme-light {')
  .replace(':root[data-theme="light"] {', ':root[data-theme="light"], .theme-light {');
const svg = (mascot, state, size) => mascot.source
  .replace(/<style>[\s\S]*?<\/style>\n?/, '')
  .replace('data-state="idle"', `data-state="${state}"`)
  .replace('width="96" height="96"', `width="${size}" height="${size}"`)
  .replace(/aria-label="[^"]+"/, `aria-label="${escape(mascot.name)}, ${state.replaceAll('-', ' ')}, ${size} pixels"`);
const panel = (mascot, theme) => `<section class="theme-panel theme-${theme}" aria-label="${theme} theme">
  <h3>${theme === 'light' ? 'Light' : 'Dark'} <span>20 / 32 / 96 px</span></h3>
  <div class="state-grid">${states.map((state, i) => `<figure data-state="${state}">
    <figcaption>${labels[i]}</figcaption>
    <div class="editor-size">${svg(mascot, state, 96)}</div>
    <div class="small-sizes"><span>${svg(mascot, state, 20)}<small>20</small></span><span>${svg(mascot, state, 32)}<small>32</small></span></div>
  </figure>`).join('')}</div>
</section>`;
const page = `<!doctype html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Agent Mascots</title>
<style>
/* A compact drawing roster first, then light/dark state sheets for close review. */
${themeCSS}
:root { --font-body: ui-sans-serif, system-ui, sans-serif; --font-label: ui-monospace, monospace; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; padding-block: 32px; padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); background: var(--bg); color: var(--text); font: 15px/1.5 var(--font-body); }
main { max-width: 1440px; margin-inline: auto; }
h1, h2, h3, p, figure { margin: 0; }
h1 { font-size: clamp(28px, 4vw, 40px); line-height: 1.2; letter-spacing: -.025em; text-wrap: balance; }
header { display: flex; align-items: end; justify-content: space-between; gap: 24px; flex-wrap: wrap; padding-bottom: 24px; }
.intro { display: grid; gap: 8px; }
.eyebrow, code, small { font-family: var(--font-label); }
.eyebrow { color: var(--accent); font-size: 12px; letter-spacing: .08em; text-transform: uppercase; }
.intro p { max-width: 65ch; color: var(--text-secondary); }
.controls { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; }
.view-controls { display: flex; gap: 4px; }
button { font: inherit; padding: 9px 12px; min-height: 44px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); cursor: pointer; }
button[aria-pressed="true"] { background: var(--accent); color: var(--text-inverse); border-color: var(--accent); }
button:focus-visible, input:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
label { display: flex; gap: 6px; align-items: center; min-height: 44px; cursor: pointer; }
input { width: 18px; height: 18px; accent-color: var(--accent); }
.roster { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); border-block: 1px solid var(--border); padding-block: 20px; gap: 20px 12px; }
.roster-item { display: grid; justify-items: center; gap: 4px; min-width: 0; }
.roster-item svg { width: 96px; height: 96px; max-width: 100%; }
.roster-item strong { font-size: 14px; font-weight: 600; }
.roster-item code { color: var(--text-secondary); font-size: 12px; }
.review-note { padding-block: 20px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; color: var(--text-secondary); }
.review-note strong { color: var(--text); font-weight: 600; }
.sheets { display: grid; gap: 28px; }
.mascot-card { min-width: 0; display: grid; gap: 12px; }
.mascot-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; }
.mascot-heading h2 { font-size: 18px; font-weight: 650; }
.mascot-heading code { color: var(--text-secondary); font-size: 12px; }
.mascot-heading p { width: 100%; color: var(--text-secondary); font-size: 14px; }
.theme-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.theme-panel { padding: 12px; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: var(--radius-lg); min-width: 0; }
.theme-panel h3 { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding-bottom: 12px; font-size: 13px; font-weight: 600; }
.theme-panel h3 span { color: var(--text-secondary); font: 11px var(--font-label); }
.state-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
figure { min-width: 0; text-align: center; display: grid; gap: 4px; align-content: start; }
figcaption { color: var(--text-secondary); font-size: 12px; min-height: 36px; display: grid; place-items: start center; }
.editor-size { height: 100px; display: grid; place-items: center; }
.editor-size svg { max-width: 100%; }
.small-sizes { display: flex; gap: 16px; justify-content: center; align-items: end; padding-top: 4px; }
.small-sizes > span { display: grid; justify-items: center; align-items: end; gap: 4px; }
.small-sizes small { font-size: 10px; color: var(--text-secondary); }
svg { display: block; flex-shrink: 0; }
${mascotCSS}
html[data-paused="true"] .mn .mn-dot { animation-play-state: paused; }
html[data-view="light"] .theme-dark, html[data-view="dark"] .theme-light { display: none; }
html[data-view="light"] .theme-pair, html[data-view="dark"] .theme-pair { grid-template-columns: minmax(0, 1fr); }
html[data-view="light"] .sheets, html[data-view="dark"] .sheets { grid-template-columns: repeat(2, minmax(0, 1fr)); }
footer { border-top: 1px solid var(--border); margin-top: 32px; padding-top: 16px; font-size: 13px; color: var(--text-secondary); }
@media (max-width: 760px) {
  body { padding-block: 20px; }
  .roster { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .theme-pair, html[data-view="light"] .sheets, html[data-view="dark"] .sheets { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 400px) {
  .state-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px 8px; }
}
</style>
</head>
<body>
<main>
<header>
  <div class="intro"><span class="eyebrow">Global Agents / first drawings</span><h1>Agent mascots</h1><p>Twelve original companions for a notes app. Compare the faces, silhouettes and states before choosing the set.</p></div>
  <div class="controls"><div class="view-controls" role="group" aria-label="Preview themes"><button type="button" data-view="both" aria-pressed="true">Side by side</button><button type="button" data-view="light" aria-pressed="false">Light</button><button type="button" data-view="dark" aria-pressed="false">Dark</button></div><label for="pause-motion"><input id="pause-motion" type="checkbox">Pause motion</label></div>
</header>
<section class="roster" aria-label="All twelve mascots">${catalog.map(m => `<div class="roster-item">${svg(m, 'idle', 96)}<strong>${escape(m.name.split(' the ')[0])}</strong><code>${m.id}</code></div>`).join('')}</section>
<div class="review-note"><strong>Every state, at actual size</strong><span>20 px mentions · 32 px chat · 96 px editor</span><span>Thinking dots fade gently. Reduced motion keeps them still.</span></div>
<div class="sheets">${catalog.map(m => `<article class="mascot-card" id="${m.id}"><div class="mascot-heading"><h2>${escape(m.name)}</h2><code>${m.id}</code><p>${escape(m.personality)}</p></div><div class="theme-pair">${panel(m, 'light')}${panel(m, 'dark')}</div></article>`).join('')}</div>
<footer>Design preview only. Nothing is connected to the app. Colors come from the existing mdnest theme tokens. To refresh this offline page after changing a drawing, run <code>node tests/agent-mascots-preview.mjs</code>.</footer>
</main>
<script>
const root = document.documentElement;
for (const button of document.querySelectorAll('button[data-view]')) {
  button.addEventListener('click', () => {
    root.dataset.view = button.dataset.view;
    root.dataset.theme = button.dataset.view === 'dark' ? 'dark' : 'light';
    for (const other of document.querySelectorAll('button[data-view]')) other.setAttribute('aria-pressed', String(other === button));
  });
}
document.getElementById('pause-motion').addEventListener('change', event => { root.dataset.paused = String(event.target.checked); });
</script>
</body>
</html>
`;
const destination = new URL('tests/agent-mascots-preview.html', root);
if (process.argv.includes('--check')) {
  if (await readFile(destination, 'utf8') !== page) throw new Error('Preview is stale. Run node tests/agent-mascots-preview.mjs.');
  console.log('Offline preview matches the SVG sources and theme tokens.');
} else {
  await writeFile(destination, page);
  console.log(fileURLToPath(destination));
}
