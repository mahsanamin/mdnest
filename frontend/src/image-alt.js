// Milkdown's image block (an image alone in its paragraph) has no place for
// alt text: it reads the alt as the picture's size and writes the size back,
// so `![a cat](c.png)` was saved as `![1.00](c.png)`. The alt is kept here as
// it was written, and replaced only when the picture has been resized.
import { imageScale } from './imageScale.js';

const sizeOf = (alt) => imageScale(alt) ?? 1;

export function withImageAlt(createSchema) {
  return (ctx) => {
    const spec = createSchema(ctx);
    return {
      ...spec,
      attrs: { ...spec.attrs, alt: { default: '', validate: 'string' } },
      parseDOM: (spec.parseDOM || []).map((rule) => ({
        ...rule,
        getAttrs: (dom) => ({ ...rule.getAttrs(dom), alt: dom.getAttribute('alt') || '' }),
      })),
      parseMarkdown: {
        ...spec.parseMarkdown,
        runner(state, node, type) {
          const alt = node.alt || '';
          state.addNode(type, { src: node.url, caption: node.title ?? '', ratio: sizeOf(alt), alt });
        },
      },
      toMarkdown: {
        ...spec.toMarkdown,
        runner(state, node) {
          const { src, caption, ratio, alt = '' } = node.attrs;
          state.openNode('paragraph');
          state.addNode('image', undefined, undefined, {
            title: caption,
            url: src,
            alt: Number(ratio) === sizeOf(alt) ? alt : Number(ratio).toFixed(2),
          });
          state.closeNode();
        },
      },
    };
  };
}
