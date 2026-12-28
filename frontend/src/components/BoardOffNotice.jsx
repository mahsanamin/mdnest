import { useEffect, useState } from 'react';
import { copyPlainText } from '../mermaid-text.js';

// useUnsaved tells the app that a board form holds something typed. The app
// then keeps the board on screen when a superadmin turns Task board off, until
// the person closes the form (App.jsx boardUnsaved).
export function useUnsaved(onUnsaved, dirty) {
  useEffect(() => {
    if (!dirty || !onUnsaved) return undefined;
    onUnsaved(true);
    return () => onUnsaved(false);
  }, [onUnsaved, dirty]);
}

// BoardOffNotice is shown in such a form: it cannot be saved now, so it offers
// what was typed as text.
export default function BoardOffNotice({ text }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="tb-off" role="alert" data-testid="board-off">
      <span>Task board was turned off on this server, so this cannot be saved now. Copy what you wrote before you close it.</span>
      <button type="button" onClick={() => { if (copyPlainText(text)) setCopied(true); }}>{copied ? 'Copied' : 'Copy text'}</button>
    </div>
  );
}
