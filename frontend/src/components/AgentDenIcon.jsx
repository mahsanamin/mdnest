// Agent Den: a woven nest with two small faces peeking over its rim. Drawn
// on a 24px grid with open arcs for the heads, so nothing has to be masked
// against the button's background, which changes on hover. Strokes and eyes
// follow currentColor; the two fills are theme tokens (App.css .agent-den-*).
// Used by the toolbar's Agent Den action and the chat header's Agents button.
export default function AgentDenIcon({ size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="agent-den-icon">
      <path className="agent-den-face" d="M3.76 13.5A4.5 4.5 0 1 1 12.24 13.5" />
      <path className="agent-den-face" d="M12.71 13.5A3.7 3.7 0 1 1 19.89 13.5" />
      <path d="M8 7.6c-.1-1.1.4-1.9 1.3-2.2" />
      <circle cx="6.6" cy="11.4" r=".85" fill="currentColor" stroke="none" />
      <circle cx="9.4" cy="11.4" r=".85" fill="currentColor" stroke="none" />
      <circle cx="15.1" cy="12" r=".75" fill="currentColor" stroke="none" />
      <circle cx="17.5" cy="12" r=".75" fill="currentColor" stroke="none" />
      <path className="agent-den-nest" d="M2.5 13.5c.6 4.3 4.4 7 9.5 7s8.9-2.7 9.5-7z" />
      <path d="M5.6 16.8c4.1 1 8.7 1 12.8 0" />
    </svg>
  );
}
