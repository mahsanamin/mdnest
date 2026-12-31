// @vitest-environment jsdom
// Random edits, on the editor's real schema, once with shared-caret.js and once
// without (T-106). Whatever goes wrong with it and not without it is its fault.
// And until the other person's changes have moved someone's caret differently,
// each thing they do, undo and redo included, must leave the same text on every
// screen and their own caret where it would be without it.
// With repeated letters the caret after an undo or redo may differ: the library
// records a letter typed beside an equal one on the far side of it, and brings
// the caret back one place off. The runs with no letter twice compare it.
// Past the seeds run here, an undo can also take away the other one of two
// equal letters: long runs with repeated letters report a few such seeds.
// SHARED_CARET_SEEDS=5000 runs more seeds.
// Not covered: a real input method (only the edits one makes), and emoji.
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { Editor, rootCtx, schemaCtx } from '@milkdown/core';
import { commonmark } from '@milkdown/preset-commonmark';
import { gfm } from '@milkdown/preset-gfm';
import { Fragment, Slice } from 'prosemirror-model';
import { AllSelection, EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { addColumnAfter, addRowAfter, deleteColumn, deleteRow, tableEditing } from 'prosemirror-tables';
import { ySyncPlugin, ySyncPluginKey, yUndoPlugin, undo, redo } from 'y-prosemirror';
import { keepTypingTogether } from '../shared-caret';

const SEEDS = Number(process.env.SHARED_CARET_SEEDS || 300);
const FIRST = Number(process.env.SHARED_CARET_FIRST || 1);
const STEPS = 30;

let schema;
let milkdown;
beforeAll(async () => {
  milkdown = await Editor.make()
    .config((ctx) => ctx.set(rootCtx, document.createElement('div')))
    .use(commonmark).use(gfm).create();
  schema = milkdown.ctx.get(schemaCtx);
});
afterAll(() => milkdown?.destroy());

function random(seed) {
  let a = seed * 2654435761 >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  return { int, pick: (list) => list[int(list.length)], chance: (p) => next() < p };
}

// `fresh` rewrites a text in letters used nowhere else, or leaves it as it is.
function startDoc(fresh) {
  const n = schema.nodes;
  const t = (text) => schema.text(fresh(text));
  const p = (text) => n.paragraph.create(null, text ? t(text) : null);
  const cell = (type, text) => type.create(null, p(text));
  return n.doc.create(null, [
    n.heading.create({ level: 2 }, t('Plan')),
    p('aab aab'),
    n.bullet_list.create(null, [n.list_item.create(null, p('milk')), n.list_item.create(null, p('eggs'))]),
    n.table.create(null, [
      n.table_header_row.create(null, [cell(n.table_header, 'a'), cell(n.table_header, 'b')]),
      n.table_row.create(null, [cell(n.table_cell, 'c'), cell(n.table_cell, 'd')]),
    ]),
    p('first line'),
    p('second line here'),
    n.blockquote.create(null, p('said')),
    n.code_block.create(null, t('x = 1')),
  ]);
}

// The shared document and an editor's document written the same way.
const marksOf = (names) => names.map((name) => name.split('--')[0]).sort().join(',');
function shared(y) {
  const out = [];
  let text = [];
  const flush = () => { if (text.length) out.push(text.join('')); text = []; };
  for (const child of y.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const d of child.toDelta()) for (const c of d.insert) text.push(`${c}[${marksOf(Object.keys(d.attributes || {}))}]`);
    } else {
      flush();
      out.push(`${child.nodeName}(${shared(child)})`);
    }
  }
  flush();
  return out.join('|');
}
function shown(node) {
  const out = [];
  let text = [];
  const flush = () => { if (text.length) out.push(text.join('')); text = []; };
  node.forEach((child) => {
    if (child.isText) {
      for (const c of child.text) text.push(`${c}[${marksOf(child.marks.map((m) => m.type.name))}]`);
    } else {
      flush();
      out.push(`${child.type.name}(${shown(child)})`);
    }
  });
  flush();
  return out.join('|');
}

// One run: two people, the same seed gives the same choices. `solo`: only the
// first of them does anything. `unique`: no letter is typed twice, so that two
// equal letters can never be what makes the runs differ.
function run(seed, { wrap, delayed, only, solo, unique }) {
  const r = random(seed);
  const found = { errors: [], broke: [], end: false, steps: [] };
  let used = 0;
  const fresh = (text) => (unique ? Array.from(text, () => String.fromCharCode(0x4e00 + used++)).join('') : text);
  const screens = () => people.map((who) => {
    const { from, to } = who.view.state.selection;
    return { caret: `${from}:${to}`, doc: shown(who.view.state.doc) };
  });
  const people = [0, 1].map((i) => {
    const doc = new Y.Doc();
    doc.clientID = i + 1;
    return { doc, fragment: doc.getXmlFragment('doc'), inbox: [], saved: null };
  });
  const attempt = (step, what, fn) => {
    try { fn(); } catch (e) { found.errors.push(`${step} ${what}: ${e.message}`); }
  };
  const same = (who) => {
    const [a, b] = [shared(who.fragment), shown(who.view.state.doc)];
    // An emptied note: nothing is shared, the editor shows its one empty line.
    return a === b || (a === '' && b === 'paragraph()');
  };
  people.forEach((who, i) => {
    who.doc.on('update', (u, origin) => {
      if (origin === 'relay') return;
      const other = people[1 - i];
      if (delayed) other.inbox.push(u);
      else Y.applyUpdate(other.doc, u, 'relay');
    });
  });
  const open = (who) => {
    // Edits are grouped for undo by the clock, which would differ between the
    // two runs. Group them until the seed says stop instead.
    who.history = new Y.UndoManager(who.fragment, { trackedOrigins: new Set([ySyncPluginKey]), captureTimeout: 1e12 });
    who.view = new EditorView(document.body.appendChild(document.createElement('div')), {
      state: EditorState.create({ schema, plugins: [ySyncPlugin(who.fragment), yUndoPlugin({ undoManager: who.history }), tableEditing()] }),
    });
  };
  open(people[0]);
  people[0].view.dispatch(people[0].view.state.tr.replaceWith(0, people[0].view.state.doc.content.size, startDoc(fresh).content));
  for (const u of people[1].inbox.splice(0)) Y.applyUpdate(people[1].doc, u, 'relay');
  open(people[1]);
  const release = wrap ? people.slice(0, only ?? 2).map((who) => keepTypingTogether(who.view)) : [];
  people.forEach((who) => { who.saved = who.view.state.doc; });

  const deliver = (step, who, count) => {
    for (const u of who.inbox.splice(0, count)) attempt(step, 'deliver', () => Y.applyUpdate(who.doc, u, 'relay'));
  };
  const somewhere = (view) => TextSelection.near(view.state.doc.resolve(r.int(view.state.doc.content.size + 1))).head;
  // A copy of something already there, in new letters when none may repeat.
  const copied = (fragment) => (!unique ? fragment : Fragment.fromArray(fragment.content.map((node) => (node.isText
    ? schema.text(fresh(node.text), node.marks)
    : node.copy(copied(node.content))))));
  const word = () => fresh(Array.from({ length: 1 + r.int(3) }, () => r.pick(['a', 'b', ' ', 'a'])).join(''));

  for (let step = 0; step < STEPS; step++) {
    const picked = r.pick(people);
    const who = solo ? people[0] : picked;
    const { view } = who;
    if (delayed && r.chance(0.2)) deliver(step, who, r.chance(0.5) ? 1 : who.inbox.length);
    const consistent = same(who);
    const before = screens();
    let what = 'nothing';
    const dispatch = (name, make) => {
      what = name;
      let tr;
      // What ProseMirror itself refuses is no edit at all.
      try { tr = make(view.state); } catch { return; }
      if (tr) attempt(step, name, () => view.dispatch(tr));
    };
    const caret = (pos) => dispatch('caret', (s) => s.tr.setSelection(TextSelection.create(s.doc, pos)));
    const range = () => {
      const a = somewhere(view);
      const b = somewhere(view);
      dispatch('select', (s) => s.tr.setSelection(TextSelection.create(s.doc, Math.min(a, b), Math.max(a, b))));
    };
    const table = (command) => {
      const cells = [];
      view.state.doc.descendants((node, pos) => { if (node.type.spec.tableRole?.includes('cell')) cells.push(pos + 2); });
      if (!cells.length) return;
      caret(r.pick(cells));
      what = command.name;
      attempt(step, command.name, () => command(view.state, (tr) => view.dispatch(tr)));
    };
    const ops = [
      () => caret(somewhere(view)),
      () => caret(somewhere(view)),
      () => dispatch('type', (s) => s.tr.insertText(word())),
      () => dispatch('type', (s) => s.tr.insertText(word())),
      () => dispatch('type', (s) => s.tr.insertText(word())),
      () => dispatch('type', (s) => s.tr.insertText(word())),
      () => dispatch('split', (s) => s.tr.split(s.selection.head)),
      () => dispatch('break', (s) => s.tr.replaceSelectionWith(schema.nodes.hardbreak.create(), false)),
      () => dispatch('image', (s) => s.tr.replaceSelectionWith(schema.nodes.image.create({ src: 'p.png' }), false)),
      () => { range(); dispatch('delete', (s) => s.tr.deleteSelection()); },
      () => { range(); dispatch('replace', (s) => s.tr.insertText(fresh('over the selection'))); },
      () => {
        const a = somewhere(view);
        const b = somewhere(view);
        const slice = view.state.doc.slice(Math.min(a, b), Math.max(a, b));
        range();
        dispatch('paste', (s) => s.tr.replaceSelection(new Slice(copied(slice.content), slice.openStart, slice.openEnd)));
      },
      () => { range(); dispatch('bold', (s) => s.tr.addMark(s.selection.from, s.selection.to, schema.marks.strong.create())); },
      () => {
        dispatch('stored mark', (s) => s.tr.addStoredMark(schema.marks.emphasis.create()));
        dispatch('type', (s) => s.tr.insertText(word()));
      },
      () => { what = 'undo'; attempt(step, what, () => undo(view.state)); },
      () => { what = 'redo'; attempt(step, what, () => redo(view.state)); },
      () => {
        if (!r.chance(0.2)) return;
        dispatch('select all', (s) => s.tr.setSelection(new AllSelection(s.doc)));
        dispatch('type', (s) => s.tr.insertText(word()));
      },
      () => table(addRowAfter),
      () => table(addColumnAfter),
      () => table(r.chance(0.5) ? deleteRow : deleteColumn),
      // What an input method does: rewrite the letters it is composing.
      () => {
        let length = 0;
        for (const text of [fresh('n'), fresh('ni'), fresh('\u4f60')]) {
          dispatch('compose', (s) => s.tr.insertText(text, s.selection.head - length, s.selection.head));
          length = text.length;
        }
      },
      // What a restore does: the whole text back as it was.
      () => {
        if (!r.chance(0.3)) return;
        dispatch('restore', (s) => s.tr.replaceWith(0, s.doc.content.size, copied(who.saved.content)));
      },
    ];
    if (r.chance(0.3)) who.history.stopCapturing();
    r.pick(ops)();
    // An undo comes back from the shared document like anyone's change, so a
    // table cell the plugin adds after it waits for the next caret move too.
    if (what === 'undo' || what === 'redo') attempt(step, 'caret', () => view.dispatch(view.state.tr));
    if (consistent && !same(who)) found.broke.push(`${step} ${what}`);
    found.steps.push({ what, actor: people.indexOf(who), before, screens: screens() });
  }
  for (let round = 0; round < 3; round++) people.forEach((who) => deliver('end', who, who.inbox.length));
  // Each then moves the caret and is compared at once: a cell the table plugin
  // added to a screen is written to the shared document at that editor's next
  // transaction.
  for (let round = 0; round < 3; round++) {
    for (const who of people) {
      deliver('end', who, who.inbox.length);
      attempt('end', 'caret', () => who.view.dispatch(who.view.state.tr));
      if (round === 2 && !same(who)) found.end = true;
    }
  }
  release.forEach((undoWrap) => undoWrap());
  people.forEach((who) => { who.view.destroy(); who.view.dom.parentNode?.remove(); who.doc.destroy(); });
  return found;
}

// The first step that differs when it should not. Keeping carets in place is
// what shared-caret is for, so once a person's caret has differed, what they do
// next may differ too. Once the text differs there is nothing left to compare.
function strayed(without, withIt, unique) {
  const moved = new Set();
  for (const [i, { what, actor, before, screens }] of withIt.steps.entries()) {
    const was = without.steps[i];
    if (before.some((s, who) => s.doc !== was.before[who].doc)) return null;
    before.forEach((s, who) => { if (s.caret !== was.before[who].caret) moved.add(who); });
    if (moved.has(actor)) continue;
    if (screens.some((s, who) => s.doc !== was.screens[who].doc)) return `${i} ${what} text`;
    const history = what === 'undo' || what === 'redo';
    if ((unique || !history) && screens[actor].caret !== was.screens[actor].caret) return `${i} ${what} caret`;
  }
  return null;
}

// `only: 1`: one person's browser has shared-caret and the other's does not yet.
test.each([
  ['both have it, each change arriving at once', { delayed: false }],
  ['both have it, changes arriving late', { delayed: true }],
  ['one has it, each change arriving at once', { delayed: false, only: 1 }],
  ['one has it, changes arriving late', { delayed: true, only: 1 }],
  ['one person alone', { solo: true }],
  ['one person alone, no letter twice', { solo: true, unique: true }],
  ['both have it, no letter twice', { delayed: false, unique: true }],
  ['both have it, changes arriving late, no letter twice', { delayed: true, unique: true }],
])('random edits, %s: nothing goes wrong only with shared-caret', (name, setup) => {
  const quiet = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')].map((s) => s.mockImplementation(() => {}));
  const wrong = [];
  for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
    const without = run(seed, { ...setup, wrap: false });
    const withIt = run(seed, { ...setup, wrap: true });
    const clean = !without.errors.length && !without.broke.length && !without.end;
    const stray = clean ? strayed(without, withIt, setup.unique) : null;
    if (stray || withIt.broke.length > without.broke.length || (clean && (withIt.errors.length || withIt.end))) {
      const { steps, ...rest } = withIt;
      wrong.push({ seed, stray, ...rest });
    }
  }
  const warned = quiet[0].mock.calls.filter((c) => String(c[0]).startsWith('shared-caret'));
  quiet.forEach((s) => s.mockRestore());
  if (process.env.SHARED_CARET_SEEDS) process.stdout.write(`${name}: seeds ${FIRST} to ${FIRST + SEEDS - 1}, wrong only with shared-caret: ${wrong.length}, warnings: ${warned.length}\n`);
  expect({ count: wrong.length, first: wrong.slice(0, 5) }).toEqual({ count: 0, first: [] });
  expect(warned).toEqual([]);
}, 3_600_000);
