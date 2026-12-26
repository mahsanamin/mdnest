import { useState } from 'react';
import ConfirmDialog from './ConfirmDialog.jsx';
import { removeSticky } from '../stickies.js';

const cut = (text, max = 80) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);

// Deleting a sticky, for the side panel and the full board: one with something
// in it asks first, an empty one just goes. Returns [ask(card), dialog]. Render
// the dialog next to the panel or board, not inside it, so its keys are its own.
export function useDeleteSticky(stickies, onChange) {
  const [card, setCard] = useState(null);
  const remove = (id) => onChange(removeSticky(stickies, id));
  const ask = (c) => {
    const empty = !c.title.trim() && !c.body.trim() && !c.items.some((i) => i.text.trim());
    if (empty) remove(c.id);
    else setCard(c);
  };
  const facts = async () => {
    const todos = card.items.filter((i) => i.text.trim());
    const name = card.title.trim() || card.body.trim() || todos[0].text.trim();
    const count = todos.length ? ` It has ${todos.length} to-do${todos.length === 1 ? '' : 's'}.` : '';
    return { lines: [`“${cut(name)}”${count}`, 'This cannot be undone.'] };
  };
  const dialog = card && (
    <ConfirmDialog
      key={card.id}
      title="Delete this sticky?"
      load={facts}
      confirmLabel="Delete"
      danger
      onConfirm={() => { remove(card.id); setCard(null); }}
      onClose={() => setCard(null)}
    />
  );
  return [ask, dialog];
}
