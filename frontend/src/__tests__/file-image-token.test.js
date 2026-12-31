// @vitest-environment jsdom
// Preview puts the sign-in token on a file image after the note's HTML has
// been parsed, never in the HTML string. Raw HTML around an image (a quote it
// does not close) can make the parser read the image's markup as part of
// another attribute, and that attribute can point at another host.
import { describe, it, expect } from 'vitest';
import { Marked } from 'marked';
import { imageScaleExtension, imageHtml } from '../imageScale.js';
import { resolveImgSrc, newFileMark, markFileImg, fileImagesFragment } from '../img-src.js';
import { sanitizeHtml } from '../sanitize.js';

// Preview's image renderer and the way it puts the result on the page.
function render(markdown, mark = newFileMark()) {
  const inst = new Marked({ breaks: true, gfm: true });
  inst.use(imageScaleExtension);
  inst.use({
    renderer: {
      image({ href, title, text, scale }) {
        const path = resolveImgSrc(href, '/api/files/ns/');
        const tag = imageHtml(path, title, text, scale);
        return path === href ? tag : markFileImg(tag, mark);
      },
    },
  });
  const el = document.createElement('div');
  el.replaceChildren(fileImagesFragment(sanitizeHtml(inst.parse(markdown)), 'TOKEN', mark));
  return el;
}

// Every attribute and style sheet that holds the token.
function holders(el) {
  return [...el.querySelectorAll('*')].flatMap((node) => [
    ...[...node.attributes].filter((a) => a.value.includes('TOKEN')).map((a) => `${node.tagName} ${a.name}=${a.value}`),
    ...(node.tagName === 'STYLE' && node.textContent.includes('TOKEN') ? ['STYLE text'] : []),
  ]);
}

const O = 'https://other.example';
const AROUND = {
  'a quote left open in the block before': `<div><img src='${O}/?q=\n\n![a](pic.png)\n\n<div>'></div>`,
  'in srcset': `<div><img srcset='${O}/?q=\n\n![a](pic.png)\n\n<div>'></div>`,
  'in a style': `<div><p style='background:url("${O}/?q=\n\n![a](pic.png)\n\n<div>")'></p></div>`,
  'in a link': `<div><a href='${O}/?q=\n\n![a](pic.png)\n\n<div>'>x</a></div>`,
  'after <?> in a line': `x <?><img src='${O}/?q= ?> ![a](pic.png) <b title="'>">`,
};

describe('raw HTML around an image cannot take the sign-in token', () => {
  for (const [name, markdown] of Object.entries(AROUND)) {
    it(name, () => {
      expect(holders(render(markdown))).toEqual([]);
    });
  }
});

describe('which images get the token', () => {
  it('a file of the namespace, sized or not, and nothing is left behind', () => {
    const el = render('![a](pic.png "t")\n\n![0.50](sub/b.png)');
    expect([...el.querySelectorAll('img')].map((i) => i.getAttribute('src')))
      .toEqual(['/api/files/ns/pic.png?token=TOKEN', '/api/files/ns/sub/b.png?token=TOKEN']);
    expect(el.innerHTML).not.toContain('data-mdnest-file');
  });

  it('not another host, a rooted path, a raw <img> or one that copies the mark', () => {
    const el = render(`![a](${O}/a.png)\n\n![b](/api/files/ns/b.png)\n\n![c](../../c.png)\n\n`
      + `<img src="/api/files/ns/d.png">\n\n<img data-mdnest-file="guess" src="/api/files/ns/e.png">`);
    expect(el.querySelectorAll('img')).toHaveLength(5);
    expect(holders(el)).toEqual([]);
  });
});

describe('the mark', () => {
  it('learned from one render gets a raw <img> nothing in the next', () => {
    const learned = newFileMark();
    expect(newFileMark()).not.toBe(learned);
    const raw = `<img data-mdnest-file="${learned}" src="/api/files/ns/e.png">`;
    expect(holders(render(raw))).toEqual([]);
  });
});

describe('an image address the browser cannot read', () => {
  it('is left alone, and the images after it still get the token', () => {
    const mark = newFileMark();
    const html = markFileImg('<img src="http://[">', mark) + markFileImg('<img src="/api/files/ns/a.png">', mark);
    const el = document.createElement('div');
    el.replaceChildren(fileImagesFragment(html, 'TOKEN', mark));
    expect([...el.querySelectorAll('img')].map((i) => i.getAttribute('src')))
      .toEqual(['http://[', '/api/files/ns/a.png?token=TOKEN']);
  });
});
