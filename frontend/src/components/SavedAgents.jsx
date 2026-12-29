import { useState } from 'react';
import { jobLine } from '../chatRoles.js';
import { deleteAgent, hideAgent, moveAgent } from '../savedAgents.js';

// The first step of Add agent in Notes First: pick one of your agents.
// Arranging is a mode of its own, so that picking stays one tap.
export default function SavedAgents({ agents, ready, onUse, onNew, onChange }) {
  const [arranging, setArranging] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [deleting, setDeleting] = useState('');
  const [dragged, setDragged] = useState('');
  const hidden = agents.filter((a) => a.hidden).length;
  const shown = agents.filter((a) => showHidden || !a.hidden);
  return (
    <section className="nf-agents" aria-label="Your agents">
      <div className="nf-agents-head">
        <button type="button" className="chat-btn chat-btn-primary" onClick={onNew}>New agent</button>
        <button type="button" className="chat-btn" aria-pressed={arranging} disabled={!ready} onClick={() => { setArranging(!arranging); setDeleting(''); }}>{arranging ? 'Done' : 'Arrange'}</button>
      </div>
      <ul data-testid="saved-agents">
        {shown.map((a, i) => (
          <li key={a.id} data-name={a.name} className={(a.hidden ? 'is-hidden' : '') + (dragged === a.id ? ' is-dragged' : '')}
            draggable={arranging}
            onDragStart={(e) => { setDragged(a.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.name); }}
            onDragEnd={() => setDragged('')}
            onDragOver={(e) => { if (dragged) e.preventDefault(); }}
            onDrop={(e) => { if (!dragged) return; e.preventDefault(); onChange(moveAgent(dragged, a.id)); setDragged(''); }}>
            {arranging ? <>
              <span className="nf-agents-name"><strong>{a.label}</strong>{a.hidden && <small>Hidden</small>}</span>
              <button type="button" className="chat-btn" disabled={i === 0} aria-label={`Move ${a.label} up`} onClick={() => onChange(moveAgent(a.id, shown[i - 1].id))}>↑</button>
              <button type="button" className="chat-btn" disabled={i === shown.length - 1} aria-label={`Move ${a.label} down`} onClick={() => onChange(moveAgent(a.id, shown[i + 1].id))}>↓</button>
              <button type="button" className="chat-btn" aria-label={`${a.hidden ? 'Show' : 'Hide'} ${a.label}`} onClick={() => onChange(hideAgent(a.id, !a.hidden))}>{a.hidden ? 'Show' : 'Hide'}</button>
              {a.own && <button type="button" className="chat-btn" onBlur={() => setDeleting('')}
                aria-label={deleting === a.id ? `Really delete ${a.label}` : `Delete ${a.label}`}
                onClick={() => { if (deleting === a.id) onChange(deleteAgent(a.id)); else setDeleting(a.id); }}>{deleting === a.id ? 'Really delete' : 'Delete'}</button>}
            </> : <button type="button" className="nf-agents-use" aria-label={`Use ${a.label}`} onClick={() => onUse(a)}>
              <strong>{a.label}</strong><small>{jobLine(a.job)}</small>
            </button>}
          </li>
        ))}
      </ul>
      {hidden > 0 && <button type="button" className="chat-btn chat-agent-full" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>
        {showHidden ? 'Leave out hidden' : `Show hidden (${hidden})`}
      </button>}
    </section>
  );
}
