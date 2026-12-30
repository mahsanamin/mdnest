// @vitest-environment jsdom
// The size of an image set in the Live editor, read by Preview (GitHub issue
// 195). Pins where the line is drawn between "this alt text is a size" and
// "this is a person's alt text", which images can have a size at all, and
// that the only thing a note controls in the inline style is a number.
import { describe, it, expect } from 'vitest';
import { Marked } from 'marked';
import { imageScale, imageScaleExtension, scaleStyle, imageHtml } from '../imageScale.js';
import { resolveImgSrc } from '../img-src.js';
import { sanitizeHtml } from '../sanitize.js';

// Preview's wiring, without the parts that need a server (the image address).
function render(markdown) {
  const inst = new Marked({ breaks: true, gfm: true });
  inst.use(imageScaleExtension);
  inst.use({
    renderer: {
      image({ href, title, text, scale }) {
        return imageHtml(href, title, text, scale);
      },
    },
  });
  const el = document.createElement('div');
  el.innerHTML = sanitizeHtml(inst.parse(markdown));
  return [...el.querySelectorAll('img')].map((img) => ({ alt: img.getAttribute('alt'), style: img.getAttribute('style') }));
}

describe('imageScale: which alt text is a size', () => {
  it('reads exactly what the Live editor writes: digits, a dot, two decimals', () => {
    expect(imageScale('0.50')).toBe(0.5);
    expect(imageScale('1.00')).toBe(1);
    expect(imageScale('1.25')).toBe(1.25);
    expect(imageScale('12.34')).toBe(12.34);
  });

  it('leaves every other alt text alone', () => {
    for (const alt of ['2.5', '1', '50%', '0.5', '.50', '0.500', ' 0.50', '0.50 ', '0.00', '-0.50', '+0.50',
      '0,50', '1e2', '0.50px', 'photo 0.50', '0.50 photo', '1234.00', '', null, undefined, 0.5]) {
      expect(imageScale(alt), JSON.stringify(alt)).toBeNull();
    }
  });
});

describe('scaleStyle: the style holds a number and nothing else', () => {
  it('scales the picture and its share of the pane together', () => {
    expect(scaleStyle(0.5)).toBe('zoom:0.5;max-width:50%');
    expect(scaleStyle(0.25)).toBe('zoom:0.25;max-width:25%');
    // 0.29 * 100 is 28.999999999999996 in floating point.
    expect(scaleStyle(0.29)).toBe('zoom:0.29;max-width:29%');
  });

  it('never makes a picture wider than the pane, and full size needs no style', () => {
    expect(scaleStyle(1.5)).toBe('zoom:1.5;max-width:100%');
    expect(scaleStyle(1)).toBe('');
    expect(scaleStyle(0)).toBe('');
    expect(scaleStyle(NaN)).toBe('');
    expect(scaleStyle('0.5;position:fixed')).toBe('');
  });
});

describe('a size in rendered Markdown', () => {
  it('sizes an image that is alone in its paragraph, and does not read the size out as alt text', () => {
    expect(render('![0.50](a.png)')).toEqual([{ alt: '', style: 'zoom:0.5;max-width:50%' }]);
    expect(render('Text.\n\n![0.75](a.png)\n\nMore.')).toEqual([{ alt: '', style: 'zoom:0.75;max-width:75%' }]);
  });

  it('uses the caption as alt text, like the Live editor', () => {
    expect(render('![0.50](a.png "A boat at sea")')).toEqual([{ alt: 'A boat at sea', style: 'zoom:0.5;max-width:50%' }]);
  });

  it('takes the size away from the alt text at full size too', () => {
    expect(render('![1.00](a.png)')).toEqual([{ alt: '', style: null }]);
  });

  it('sizes an image that is alone in a list item', () => {
    expect(render('- ![0.50](a.png)\n- text')).toEqual([{ alt: '', style: 'zoom:0.5;max-width:50%' }]);
  });

  it('leaves an image inside a line of text as it is: the Live editor does not size it either', () => {
    expect(render('See ![0.50](a.png) here.')).toEqual([{ alt: '0.50', style: null }]);
    expect(render('![0.50](a.png) ![0.50](b.png)')).toEqual([{ alt: '0.50', style: null }, { alt: '0.50', style: null }]);
    expect(render('[![0.50](a.png)](https://example.com)')).toEqual([{ alt: '0.50', style: null }]);
    expect(render('| a |\n|---|\n| ![0.50](a.png) |')).toEqual([{ alt: '0.50', style: null }]);
  });

  it('keeps a real alt text that only looks like a number', () => {
    expect(render('![2.5](a.png)')).toEqual([{ alt: '2.5', style: null }]);
    expect(render('![3](a.png)')).toEqual([{ alt: '3', style: null }]);
    expect(render('![0.50 scale](a.png)')).toEqual([{ alt: '0.50 scale', style: null }]);
  });

  it('gives a note no way to add a style of its own through the size', () => {
    for (const alt of ['0.50;position:fixed', '0.50%;top:0', 'zoom:0.50', '0.50 !important']) {
      const [img] = render(`![${alt}](a.png)`);
      expect(img.style, alt).toBeNull();
    }
    const [img] = render('![0.50](a.png "x\\" style=\\"position:fixed")');
    expect(img.style).toBe('zoom:0.5;max-width:50%');
    expect(img.alt).toBe('x" style="position:fixed');
  });
});

// The address, the caption and the alt text come from the note and are put
// inside quotes. A quote in them must stay part of the value: an attribute of
// the note's own could send the sign-in token in the address to another host.
function dom(markdown) {
  const inst = new Marked({ breaks: true, gfm: true });
  inst.use(imageScaleExtension);
  inst.use({
    renderer: {
      image({ href, title, text, scale }) {
        return imageHtml(resolveImgSrc(href, '/api/files/ns/', 'TOKEN'), title, text, scale);
      },
    },
  });
  const el = document.createElement('div');
  el.innerHTML = sanitizeHtml(inst.parse(markdown));
  return [...el.querySelectorAll('img')];
}
const names = (img) => [...img.attributes].map((a) => a.name).sort();
const OTHER = 'https://other.example/a';

describe('a quote in an image cannot add an attribute', () => {
  it('in the address, with and without a size', () => {
    for (const address of [`<x" srcset="${OTHER}>`, `x"srcset="${OTHER}`]) {
      for (const alt of ['a', '0.50']) {
        const [img] = dom(`![${alt}](${address})`);
        expect(img.getAttribute('srcset'), `${alt} ${address}`).toBeNull();
        expect(img.getAttribute('src')).toMatch(/^\/api\/files\/ns\/x.*\?token=TOKEN$/);
      }
    }
  });

  it('in the caption and in the alt text', () => {
    const [titled] = dom(`![a](x 't" srcset="${OTHER}')`);
    expect(names(titled)).toEqual(['alt', 'src', 'title']);
    expect(titled.title).toBe(`t" srcset="${OTHER}`);
    const [described] = dom(`![a" srcset="${OTHER}](x)`);
    expect(names(described)).toEqual(['alt', 'src']);
    expect(described.alt).toBe(`a" srcset="${OTHER}`);
  });

  it('leaves entities in an ordinary image as they were', () => {
    const [img] = dom('![Tom &amp; Jerry](a.png?x=1&y=2 "A &amp; B")');
    expect([img.alt, img.title]).toEqual(['Tom & Jerry', 'A & B']);
  });

  it('never gives a raw HTML image the token', () => {
    const imgs = dom(`<img src="${OTHER}">\n\n<img src="pic.png" srcset="${OTHER} 2x">\n\n<img srcset="//other.example/b">`);
    expect(imgs).toHaveLength(3);
    for (const img of imgs) expect(img.outerHTML).not.toContain('TOKEN');
  });
});
