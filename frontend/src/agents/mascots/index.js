import owl from './owl.svg?raw';
import fox from './fox.svg?raw';
import hedgehog from './hedgehog.svg?raw';
import octopus from './octopus.svg?raw';
import blob from './blob.svg?raw';
import bookworm from './bookworm.svg?raw';
import moth from './moth.svg?raw';
import snail from './snail.svg?raw';
import bat from './bat.svg?raw';
import sprout from './sprout.svg?raw';
import pebble from './pebble.svg?raw';
import nestling from './nestling.svg?raw';
import { sanitizeSvg } from '../../sanitize.js';

export const mascotStates = Object.freeze(['idle', 'thinking', 'answering', 'could-not-answer']);

// Metadata stays with the drawing. There are no user-supplied SVGs or labels.
// Import this catalog only from the future lazy-loaded Agents feature.
export const mascots = Object.freeze([
  owl, fox, hedgehog, octopus, blob, bookworm,
  moth, snail, bat, sprout, pebble, nestling,
].map(svg => {
  const id = svg.match(/data-mascot="([^"]+)"/)[1];
  const name = svg.match(/<title>([^<]+)<\/title>/)[1];
  const personality = svg.match(/<desc>([^<]+)<\/desc>/)[1];
  return Object.freeze({
    id, name, personality,
    // Set the rendered SVG's width/height in the caller. Unknown states use idle.
    render(state = 'idle') {
      const selected = mascotStates.includes(state) ? state : 'idle';
      const clean = sanitizeSvg(svg
        .replace('data-state="idle"', `data-state="${selected}"`)
        .replace(/aria-label="[^"]+"/, `aria-label="${name}, ${selected.replaceAll('-', ' ')}"`));
      // The SVG sanitizer profile drops role. Restore this fixed accessibility
      // attribute only, without widening the shared sanitizer's allowlist.
      return clean.replace('<svg ', '<svg role="img" ');
    },
  });
}));
