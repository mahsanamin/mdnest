import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GROUPS, featureRows } from '../features.js';
import { getFeatureSwitches, setFeatureSwitch, resetFeatureSwitch } from '../api.js';
import { whatsNewPageUrl } from '../whatsNew.js';
import { copyPlainText } from '../mermaid-text.js';
import './FeaturesScreen.css';

// FeaturesScreen: every mdnest feature, whether it is on for this install and
// how to use it. The features that can change while the server runs come
// first, and a superadmin has a switch on each of those rows. For the others
// it says what to set on the server. The state comes from /api/config (passed
// in as `config`); the switches come from /api/admin/features, which is asked
// only here and only for a superadmin.
// Loaded only when someone opens it from the user menu or the version popover.
const STATE_TEXT = { on: 'On', off: 'Off', server: 'Set up on the server' };
const STATE_TITLE = {
  on: 'This install has it on.',
  off: 'This install has it off.',
  server: 'mdnest cannot tell from here. Ask whoever runs this server.',
};

// Where a switch's value comes from: the config file, or who saved it.
function SwitchInfo({ sw, busy, onReset }) {
  const word = (on) => (on ? 'on' : 'off');
  if (sw.saved === null) {
    return <p className="features-note" data-testid="feature-source">From the config file (<code>{sw.setting}</code>).</p>;
  }
  const when = sw.updatedAt ? ` on ${new Date(sw.updatedAt).toLocaleDateString()}` : '';
  return (
    <p className="features-note" data-testid="feature-source">
      Turned {word(sw.saved)}{sw.updatedBy ? ` by ${sw.updatedBy}` : ''}{when}. The config file says {word(sw.default)}.{' '}
      <button type="button" className="features-reset" data-testid="feature-reset" disabled={busy} onClick={onReset}
        title={`Remove the saved switch and use ${sw.setting} from the config file`}>Reset</button>
    </p>
  );
}

// One plain line before a feature goes off for everyone.
function ConfirmOff({ text, onConfirm, onCancel }) {
  const keepRef = useRef(null);
  useEffect(() => { keepRef.current?.focus(); }, []);
  return (
    <div className="features-confirm" role="group" aria-label="Turn it off?" data-testid="feature-confirm"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }}>
      <p>{text}</p>
      <div className="features-confirm-actions">
        <button type="button" className="modal-btn" ref={keepRef} onClick={onCancel} data-testid="feature-keep">Keep it on</button>
        <button type="button" className="modal-btn-primary" onClick={onConfirm} data-testid="feature-turn-off">Turn off for everyone</button>
      </div>
    </div>
  );
}

function FeatureRow({ row, sw, canSwitch, act }) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(null); // { text, fn }: asked before turning off
  const switchRef = useRef(null);
  const copy = () => {
    if (copyPlainText(row.prompt)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  const run = async (fn) => {
    setBusy(true);
    setError('');
    try { return await act(fn); } catch (e) { setError(e.message || 'The switch could not be saved'); } finally { setBusy(false); }
    return null;
  };
  const closeConfirm = () => { setConfirm(null); switchRef.current?.focus(); };
  const askOff = async (fn) => {
    // Ask the server again first, so the number of waiting requests is right.
    const list = await run(getFeatureSwitches);
    if (list) setConfirm({ fn, text: row.offText(row.config, list.find((f) => f.key === row.key)?.waiting || 0) });
  };
  const flip = () => {
    if (busy || confirm) return;
    if (sw.on) askOff(() => setFeatureSwitch(row.key, false));
    else run(() => setFeatureSwitch(row.key, true));
  };
  const reset = () => {
    // Going back to a config file that says off is turning it off.
    if (sw.on && !sw.default) askOff(() => resetFeatureSwitch(row.key));
    else run(() => resetFeatureSwitch(row.key));
  };
  const wanted = sw && (sw.saved ?? sw.default);
  const reason = sw && !sw.on ? sw.reason : '';
  const needs = reason ? reason + (wanted ? ' It is set to on, so it comes back by itself.' : '') : row.needsText;

  return (
    <li className={`features-row features-row--${row.state}`} data-testid={`feature-${row.id}`} data-state={row.state}>
      <div className="features-row-body">
        <div className="features-row-head">
          <span className="features-row-name" id={`feature-name-${row.id}`}>{row.name}</span>
          <span className={`features-state features-state--${row.state}`} title={STATE_TITLE[row.state]} data-testid="feature-state">
            {STATE_TEXT[row.state]}
          </span>
          {row.label && <span className="features-label">{row.label}</span>}
        </div>
        <p className="features-how">{row.how}</p>
        {row.detailText && <p className="features-note">{row.detailText}</p>}
        {needs && <p className="features-note features-note--needs" data-testid="feature-needs">{needs}</p>}
        {sw && <SwitchInfo sw={sw} busy={busy} onReset={reset} />}
        {row.key && !canSwitch && (
          <p className="features-note" data-testid="feature-ask">A superadmin can turn this {row.state === 'on' ? 'off' : 'on'} from this screen.</p>
        )}
        {confirm && <ConfirmOff text={confirm.text} onCancel={closeConfirm}
          onConfirm={() => { closeConfirm(); run(confirm.fn); }} />}
        {error && <p className="features-error" role="alert" data-testid="feature-error">{error}</p>}
        {row.restartText && <p className="features-note" data-testid="feature-restart">{row.restartText}</p>}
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
      {sw && (
        <div className="features-row-control">
          <button type="button" role="switch" ref={switchRef} className="features-switch" data-testid="feature-switch"
            aria-checked={sw.on} aria-labelledby={`feature-name-${row.id}`} aria-busy={busy}
            disabled={!sw.on && !!sw.reason} onClick={flip}>
            <span className="features-switch-knob" />
          </button>
        </div>
      )}
    </li>
  );
}

export default function FeaturesScreen({ config, canSwitch, onSwitched, onClose }) {
  const [switches, setSwitches] = useState(null);
  const [loadError, setLoadError] = useState('');
  const dialogRef = useRef(null);
  const rows = useMemo(() => featureRows(config).map((r) => ({ ...r, config: config || {} })), [config]);
  const whatsNew = whatsNewPageUrl(config?.version);

  // Every call returns the whole list, since one switch can move another
  // (Notes First goes off with Chats). The app follows the same answer.
  const act = useCallback(async (fn) => {
    const list = await fn();
    setSwitches(Object.fromEntries(list.map((f) => [f.key, f])));
    onSwitched(list);
    return list;
  }, [onSwitched]);

  useEffect(() => {
    if (canSwitch) act(getFeatureSwitches).catch((e) => setLoadError(e.message));
  }, [canSwitch, act]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Focus goes into the dialog, and back where it was on close.
  useEffect(() => {
    const previous = document.activeElement;
    dialogRef.current?.focus();
    return () => previous?.focus?.();
  }, []);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide settings-dialog features-screen" role="dialog" aria-modal="true" aria-labelledby="features-title"
        tabIndex={-1} ref={dialogRef} data-testid="features-screen" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <h3 id="features-title">Features</h3>
          <button type="button" className="modal-close-btn settings-close" onClick={onClose} aria-label="Close features" title="Close (Esc)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
          </button>
        </div>
        <div className="features-body">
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
          {loadError && <p className="features-error" role="alert" data-testid="features-load-error">{loadError}</p>}
          {GROUPS.map((g) => (
            <section key={g.id} className="features-group" data-testid={`features-group-${g.id}`}>
              <h4>{g.title}</h4>
              {g.id === 'switch' && canSwitch && (
                <p className="features-group-note">A switch changes the feature for everyone on this server, without a restart. Other open tabs follow within about a minute.</p>
              )}
              <ul className="features-list">
                {rows.filter((r) => r.group === g.id).map((r) => (
                  <FeatureRow key={r.id} row={r} sw={r.key && switches?.[r.key]} canSwitch={canSwitch} act={act} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
