// Empty lines in the Live editor. Milkdown saves an empty paragraph as
// <br />, so a person who pressed Enter twice got a tag in their file. Here an
// empty paragraph is not written at all: the blocks around it are already
// separated by an empty line. Markdown has no way to hold more than that, so
// extra ones stay on screen only until the note is opened again.
//
// A <br> that is in the file is kept as it was written: it is read as an empty
// paragraph (or table cell) that remembers its tag, and written back from it.
//
// Used by LiveEditorCrepe.jsx: remove Milkdown's remarkPreserveEmptyLinePlugin,
// use blankLines instead, and wrap the schemas with the with* functions.

import { $node, $prose, $remark } from '@milkdown/utils';
import { docSchema } from '@milkdown/preset-commonmark';
import { Plugin } from '@milkdown/prose/state';
import { Fragment } from '@milkdown/prose/model';

const BR_RE = /^<br\s*\/?\s*>$/i;
const isBr = (node) => node?.type === 'html' && BR_RE.test((node.value || '').trim());
const BLOCK_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);
const EMPTY_TASK_RE = /^\[([ xX])\]$/;

export function readBlankLines(node) {
  if (!node.children) return;
  // An empty checkbox: GFM reads "- [ ]" with nothing after it as text.
  const first = node.children[0];
  if (node.type === 'listItem' && node.checked == null && first?.type === 'paragraph' && first.children.length === 1) {
    const task = first.children[0].type === 'text' && EMPTY_TASK_RE.exec(first.children[0].value);
    if (task) {
      node.checked = task[1] !== ' ';
      first.children = [];
    }
  }
  if ((node.type === 'paragraph' || node.type === 'tableCell') && node.children.length === 1 && isBr(node.children[0])) {
    node.emptyTag = node.children[0].value;
    node.children = [];
    return;
  }
  if (BLOCK_PARENTS.has(node.type)) {
    node.children = node.children.map((child) => (isBr(child) ? { type: 'paragraph', emptyTag: child.value, children: [] } : child));
  }
  node.children.forEach(readBlankLines);
}

const readPlugin = $remark('mdnest-blank-lines', () => () => readBlankLines);

// Milkdown leaves out an empty paragraph at the end of the document, with its
// tag. withBlankParagraph already leaves out the ones that have none.
const wholeDoc = $node('doc', (ctx) => {
  const spec = docSchema.schema;
  return {
    ...spec,
    toMarkdown: {
      ...spec.toMarkdown,
      runner: (state, node) => { state.openNode('root'); state.next(node.content); },
    },
  };
});

// A line that got text is no longer the tag it was read from, also when it is
// emptied or split afterwards.
const forgetTag = $prose(() => new Plugin({
  appendTransaction(trs, _old, state) {
    if (!trs.some((tr) => tr.docChanged)) return null;
    const { $head } = state.selection;
    const { parent } = $head;
    if (!parent.attrs.emptyTag || !parent.content.size) return null;
    return state.tr.setNodeAttribute($head.before(), 'emptyTag', null);
  },
}));

export const blankLines = [readPlugin, wholeDoc, forgetTag].flat();

const isBlank = (node) => node.type.name === 'paragraph' && node.content.size === 0 && !node.attrs.emptyTag;

export function withBlankParagraph(createSchema) {
  return (ctx) => {
    const spec = createSchema(ctx);
    return {
      ...spec,
      attrs: { ...spec.attrs, emptyTag: { default: null, validate: 'string|null' } },
      parseMarkdown: {
        ...spec.parseMarkdown,
        runner(state, node, type) {
          if (!node.emptyTag) spec.parseMarkdown.runner(state, node, type);
          else state.openNode(type, { emptyTag: node.emptyTag }).closeNode();
        },
      },
      toMarkdown: {
        ...spec.toMarkdown,
        runner(state, node) {
          if (isBlank(node)) return;
          if (node.content.size) spec.toMarkdown.runner(state, node);
          else state.openNode('paragraph').addNode('html', undefined, node.attrs.emptyTag).closeNode();
        },
      },
    };
  };
}

// For table_cell and table_header, whose text is written without a paragraph.
export function withBlankCell(createSchema) {
  return (ctx) => {
    const spec = createSchema(ctx);
    return {
      ...spec,
      parseMarkdown: {
        ...spec.parseMarkdown,
        runner(state, node, type) {
          if (!node.emptyTag) spec.parseMarkdown.runner(state, node, type);
          else {
            state.openNode(type, { alignment: node.align })
              .openNode(state.schema.nodes.paragraph, { emptyTag: node.emptyTag }).closeNode().closeNode();
          }
        },
      },
      toMarkdown: {
        ...spec.toMarkdown,
        runner(state, node) {
          const text = node.firstChild;
          if (node.childCount !== 1 || text.content.size || !text.attrs.emptyTag) spec.toMarkdown.runner(state, node);
          else state.openNode('tableCell').addNode('html', undefined, text.attrs.emptyTag).closeNode();
        },
      },
    };
  };
}

// An empty list line is still a line of the list: "*", or "* [ ]" for a
// checkbox (the Markdown writer puts the box only in front of text).
export function withBlankTask(createSchema) {
  return (ctx) => {
    const spec = createSchema(ctx);
    return {
      ...spec,
      toMarkdown: {
        ...spec.toMarkdown,
        runner(state, node) {
          const { checked, label, listType, spread } = node.attrs;
          if (!node.firstChild || !isBlank(node.firstChild)) {
            spec.toMarkdown.runner(state, node);
            return;
          }
          state.openNode('listItem', undefined, { label, listType, spread });
          const box = checked ? '[x]' : '[ ]';
          state.addNode('paragraph', checked == null ? [] : [{ type: 'html', value: box }]);
          state.next(node.content.cut(node.firstChild.nodeSize));
          state.closeNode();
        },
      },
    };
  };
}

// `next` is a document read from a file, so it has none of the empty lines that
// are only on screen in `current`. Put them in where the block before or after
// is the same, or applying `next` would take away the empty line the person is
// about to write on. `head` is the caret: an empty line at the very end is kept
// only when the caret is in it.
export function keepBlankLines(current, next, key, head) {
  const kept = [];
  const blanks = []; // [number of kept blocks before it, node]
  current.forEach((node, offset, index) => {
    if (!isBlank(node)) { kept.push(key(node)); return; }
    const caretIn = head > offset && head < offset + node.nodeSize;
    if (index < current.childCount - 1 || caretIn) blanks.push([kept.length, node]);
  });
  if (!blanks.length) return next;
  const blocks = [];
  next.forEach((node) => blocks.push(node));
  const keys = blocks.map(key);
  const shift = blocks.length - kept.length;
  const at = new Map();
  for (const [before, node] of blanks) {
    let place = -1;
    if (before === 0 || keys[before - 1] === kept[before - 1]) place = before;
    else if (before === kept.length || keys[before + shift] === kept[before]) place = before + shift;
    if (place < 0 || place > blocks.length) continue;
    at.set(place, [...(at.get(place) || []), node]);
  }
  const out = [];
  for (let i = 0; i <= blocks.length; i += 1) {
    out.push(...(at.get(i) || []));
    if (i < blocks.length) out.push(blocks[i]);
  }
  return next.copy(Fragment.from(out));
}

// Joining a shared note puts the shared document on screen, which does not
// have an empty line that only this person had. When the caret was in one, put
// it back: `tr` is on the shared document, `before` is the one that was there.
export function restoreCaretLine(tr, before, head, key) {
  const lineAt = (doc) => (head <= doc.content.size ? doc.resolve(head).parent : null);
  const was = lineAt(before);
  const now = lineAt(tr.doc);
  if (!was || !isBlank(was) || (now && now.isTextblock && isBlank(now))) return tr;
  const next = keepBlankLines(before, tr.doc, key, head);
  const added = next.content.size - tr.doc.content.size;
  const start = tr.doc.content.findDiffStart(next.content);
  return start === null ? tr : tr.replace(start, start, next.slice(start, start + added));
}
