import { useEffect, useMemo, useState } from 'react';
import { GROUPS, featureRows } from '../features.js';
import { whatsNewPageUrl } from '../whatsNew.js';
import { copyPlainText } from '../mermaid-text.js';
import './FeaturesScreen.css';

// FeaturesScreen: every mdnest feature, whether it is on for this install,
// how to use it, and for one that is off, how to turn it on. Read-only: the
// state comes from /api/config (passed in as `config`), and nothing is saved.
// Loaded only when someone opens it from the user menu or the version popover.
//
// Each row keeps an empty `.features-row-control` cell on the right, where a
// superadmin on/off switch will go later.
const STATE_TEXT = { on: 'On', off: 'Off', server: 'Set up on the server' };
const STATE_TITLE = {
  on: 'This install has it on.',
  off: 'This install has it off.',
  server: 'mdnest cannot tell from here. Ask whoever runs this server.',
};

function FeatureRow({ row }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (copyPlainText(row.prompt)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <li className={`features-row features-row--${row.state}`} data-testid={`feature-${row.id}`} data-state={row.state}>
      <div className="features-row-body">
        <div className="features-row-head">
          <span className="features-row-name">{row.name}</span>
          <span className={`features-state features-state--${row.state}`} title={STATE_TITLE[row.state]} data-testid="feature-state">
            {STATE_TEXT[row.state]}
          </span>
          {row.label && <span className="features-label">{row.label}</span>}
        </div>
        <p className="features-how">{row.how}</p>
        {row.detailText && <p className="features-note">{row.detailText}</p>}
        {row.needsText && <p className="features-note features-note--needs" data-testid="feature-needs">{row.needsText}</p>}
        {row.state !== 'on' && row.enable && (
          <div className="features-enable" data-testid="feature-enable">
            <p className="features-enable-title">To turn it on (whoever runs this server):</p>
            <ol>
              <li>
                In <code>mdnest.conf</code>, set{' '}
                {row.enable.map((line, i) => (
                  <span key={line}>{i > 0 && ' and '}<code>{line}</code></span>
                ))}
              </li>
              <li>Run <code>./mdnest-server rebuild</code></li>
            </ol>
            {row.note && <p className="features-note">{row.note}</p>}
            <div className="features-prompt">
              <div className="features-prompt-head">
                <span>Or ask your AI session:</span>
                <button type="button" onClick={copy} data-testid="feature-copy-prompt">{copied ? 'Copied' : 'Copy prompt'}</button>
              </div>
              <p className="features-prompt-text" data-testid="feature-prompt">{row.prompt}</p>
            </div>
          </div>
        )}
        <a className="features-guide" href={row.url} target="_blank" rel="noopener noreferrer" data-testid="feature-guide">
          Full guide →
        </a>
      </div>
      <div className="features-row-control" aria-hidden="true" />
    </li>
  );
}

export default function FeaturesScreen({ config, onClose }) {
  const rows = useMemo(() => featureRows(config), [config]);
  const whatsNew = whatsNewPageUrl(config?.version);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide features-screen" role="dialog" aria-label="Features" data-testid="features-screen" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <h3>Features</h3>
          <button className="modal-close-btn" onClick={onClose} aria-label="Close">x</button>
        </div>
        <div className="features-intro">
          <p>
            What mdnest can do, and which features are on for this server
            {config?.version ? ` (v${config.version})` : ''}.
          </p>
          <a className="features-whats-new" data-testid="features-whats-new" href={whatsNew} target="_blank" rel="noopener noreferrer"
            title="Opens mdnest.dev: each release with screenshots">
            What's new in mdnest →
          </a>
        </div>
        {GROUPS.map((g) => {
          const list = rows.filter((r) => r.group === g.id);
          return (
            <section key={g.id} className="features-group">
              <h4>{g.title}</h4>
              <ul className="features-list">
                {list.map((r) => <FeatureRow key={r.id} row={r} />)}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
