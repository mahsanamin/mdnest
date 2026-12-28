import { describe, it, expect } from 'vitest';
import { Marked } from 'marked';
import { chatWikiLinks, chatLinkRenderer } from '../chat.js';

const md = new Marked({ gfm: true, breaks: true }).use({ renderer: chatLinkRenderer }, chatWikiLinks);

describe('note links in chat messages (T-083)', () => {
  it('renders [[note]] as a link that carries the page', () => {
    const html = md.parse('See [[Welcome]] and [[docs/Plan#Dates|the plan]]');
    expect(html).toContain('<a class="wikilink" href="#" data-wiki="Welcome">Welcome</a>');
    expect(html).toContain('data-wiki="docs/Plan" data-heading="Dates">the plan</a>');
  });

  it('leaves code and a bare heading alone', () => {
    expect(md.parse('`[[Welcome]]`')).not.toContain('data-wiki');
    expect(md.parse('[[#Dates]]')).not.toContain('data-wiki');
  });

  it('escapes what was typed', () => {
    const html = md.parse('[[a"<b>]]');
    expect(html).not.toContain('<b>');
    expect(html).toContain('data-wiki="a&quot;&lt;b&gt;"');
  });
});
