import { lazy, Suspense, useState, useEffect, useCallback, useRef } from 'react';
import ChunkErrorBoundary from './ChunkErrorBoundary.jsx';
import { loadWithRetry } from '../lazyWithRetry.js';

const PagesSettings = lazy(() => loadWithRetry(() => import('./Pages.jsx')).then((m) => ({ default: m.PagesSettings })));
const AgentsSettings = lazy(() => loadWithRetry(() => import('../agents/Agents.jsx')).then((m) => ({ default: m.AgentsSettings })));
import { changePassword, listTokens, createToken, revokeToken, restartServer, readBootId, waitForRestart, getWorkspaceStatus, getMyGitBackup, saveMyGitBackup, turnOffMyGitBackup } from '../api.js';
import { SyncState, RepoFields, repoPayload } from './AdminGit.jsx';
import { settingsSections, pickSection, stepSection } from '../settingsSections.js';
import { CloseButton, useEscapeToClose } from './DialogClose.jsx';
import { passwordProblem } from '../passwordRule.js';

// Derive server URL from current browser location
function getServerUrl() {
  return window.location.origin;
}

// A code snippet with a one-click copy button. Uses the async Clipboard API
// when available (HTTPS / localhost) and falls back to execCommand for
// non-secure contexts (a LAN install served over plain http), so copy works
// everywhere mdnest runs.
function CodeBlock({ code, label }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(code);
      } else {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked — no-op */ }
  };
  return (
    <div className="settings-code">
      {label && <div className="code-label">{label}</div>}
      <button
        type="button"
        className={`settings-copy-btn${copied ? ' copied' : ''}`}
        onClick={copy}
        title={copied ? 'Copied!' : 'Copy'}
        aria-label={copied ? 'Copied' : 'Copy to clipboard'}
      >
        {copied ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
        )}
      </button>
      <pre>{code}</pre>
    </div>
  );
}

const SECTION_LEADS = {
  appearance: 'How mdnest looks for you.',
  password: 'Change the password you sign in with, and your username if you want.',
  tokens: "Tokens let the CLI, MCP clients and scripts act as you. They don't expire, so revoke one when it is no longer needed.",
  personal: 'A Git backup of the namespace that is yours alone.',
  cli: 'Read, write and search your notes from a terminal.',
  mcp: 'Let AI assistants such as Claude and Cursor read, write, search and organize your notes.',
  api: 'Every endpoint accepts an API token as a Bearer token in the Authorization header.',
  // Pages and Agents name the open namespace instead, when there is one.
  pages: 'Back up and restore the HTML pages in the open namespace. No namespace is open.',
  agents: 'The login runner that runs agents in the open namespace. No namespace is open.',
  server: 'Restart the mdnest backend, for example when it is stuck, without signing in to the server.',
};

function Settings({ notesFirst, onNotesFirst, onClose, userProvider, themePreference, resolvedTheme, onChangeTheme, serverDefaultTheme, serverVersion, canRestart, pages, agents, serverAlias, namespace, canManagePages, onPagesRestored, initialSection }) {
  // Hide Password in any federated mode: identity lives with the external
  // provider (Firebase Auth / corporate SSO IdP), not in mdnest's users
  // table, and the change-password endpoint refuses these accounts anyway.
  const passwordEnabled = userProvider !== 'firebase' && userProvider !== 'sso';
  // A Git backup of your personal namespace works only where the server keeps
  // namespaces in git; on the plain-files backend (and in single mode) nothing
  // would read it, so the section is not shown.
  const [gitStatus, setGitStatus] = useState(null);
  useEffect(() => {
    let alive = true;
    getWorkspaceStatus().then((s) => { if (alive) setGitStatus(s); });
    return () => { alive = false; };
  }, []);
  const personalTab = !!gitStatus?.mirroring;
  const groups = settingsSections({ passwordEnabled, personal: personalTab, pages: !!pages?.enabled, agents: !!agents?.enabled, canRestart: !!canRestart });

  const [wanted, setWanted] = useState(initialSection || 'appearance');
  const tab = pickSection(groups, wanted);
  // A section stays mounted once opened, so moving to another one and back
  // never throws away a half-typed password or token name. Sections are only
  // mounted when first opened, so Agents and Pages fetch nothing until then.
  const [visited, setVisited] = useState(() => new Set());
  // Bumped when a token is made outside the API Tokens section (the CLI
  // section's button), so the list there, kept mounted, reads it again.
  const [tokensVersion, setTokensVersion] = useState(0);
  if (!visited.has(tab)) setVisited((v) => new Set(v).add(tab));
  // On a phone the section list and the open section take turns; this says
  // which one is showing. On a wider screen both show and it is ignored.
  const [paneOpen, setPaneOpen] = useState(!!initialSection);
  const tabRefs = useRef({});
  const dialogRef = useRef(null);

  const open = (id, focus = false) => {
    setWanted(id);
    setPaneOpen(true);
    if (focus) tabRefs.current[id]?.focus();
  };
  const navKey = (e) => {
    const next = stepSection(groups, tab, e.key);
    if (next !== tab) { e.preventDefault(); setWanted(next); tabRefs.current[next]?.focus(); }
  };
  useEffect(() => {
    const previous = document.activeElement;
    tabRefs.current[tab]?.focus();
    return () => previous?.focus?.();
    // Only on open: focus the list, and give focus back on close.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Escape closes, except while something typed would be lost: a token name,
  // the password form, or the Git backup form being filled in.
  useEscapeToClose(onClose, {
    keep: () => {
      const el = dialogRef.current;
      if (!el) return false;
      if (el.querySelector('.adm-git-form')) return true;
      return [...el.querySelectorAll('.token-create-row input, .settings-pane form input')].some((i) => i.value !== '');
    },
  });

  const label = groups.flatMap((g) => g.items).find((i) => i.id === tab)?.label;
  const show = (id) => visited.has(id) || id === tab;
  const pane = (id, children) => show(id) && (
    <div key={id} className="settings-pane" role="tabpanel" id={`settings-pane-${id}`} aria-labelledby={`settings-tab-${id}`} hidden={id !== tab}>
      {children}
    </div>
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className={`modal modal-wide settings-dialog${paneOpen ? ' pane-open' : ''}`} role="dialog" aria-modal="true" aria-labelledby="settings-title" ref={dialogRef}
        onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <button type="button" className="settings-back" onClick={() => setPaneOpen(false)} aria-label="Back to all settings">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          <h3 id="settings-title">Settings</h3>
          <CloseButton onClick={onClose} />
        </div>
        <div className={`settings-shell${paneOpen ? ' pane-open' : ''}`}>
          <nav className="settings-nav" aria-label="Settings sections">
            <div className="settings-tabs" role="tablist" aria-orientation="vertical" onKeyDown={navKey}>
              {groups.map((g) => (
                <div key={g.id} className="settings-group" role="presentation">
                  <div className="settings-group-title" role="presentation">
                    {g.title}
                    {g.id === 'namespace' && <span className="settings-group-note">{namespace || 'none open'}</span>}
                    {g.note && <span className="settings-group-note">{g.note}</span>}
                  </div>
                  {g.items.map((item) => (
                    <button key={item.id} type="button" role="tab" id={`settings-tab-${item.id}`}
                      ref={(el) => { tabRefs.current[item.id] = el; }}
                      aria-selected={tab === item.id} aria-controls={`settings-pane-${item.id}`}
                      tabIndex={tab === item.id ? 0 : -1}
                      className={tab === item.id ? 'active' : ''}
                      onClick={() => open(item.id)}>{item.label}</button>
                  ))}
                </div>
              ))}
            </div>
          </nav>
          <div className="settings-main">
            <div className="settings-pane-head">
              <h4 className="settings-pane-title">{label}</h4>
              <p className="settings-lead">
                {tab === 'pages' && namespace ? <>Back up and restore the HTML pages in <code>{namespace}</code>.</>
                  : tab === 'agents' && namespace ? <>The login runner that runs agents in <code>{namespace}</code>. An admin sets it up.</>
                  : SECTION_LEADS[tab]}
                {tab === 'cli' && serverVersion && <> This server runs <code>v{serverVersion}</code>.</>}
              </p>
            </div>
            {pane('appearance', (
              <AppearanceTab notesFirst={notesFirst} onNotesFirst={onNotesFirst}
                preference={themePreference}
                resolved={resolvedTheme}
                serverDefault={serverDefaultTheme}
                onChange={onChangeTheme}
              />
            ))}
            {pane('tokens', <TokensTab version={tokensVersion} />)}
            {pane('cli', <CliTab onTokenCreated={() => setTokensVersion((v) => v + 1)} />)}
            {pane('mcp', <McpTab onTokens={() => open('tokens', true)} />)}
            {pane('api', <ApiTab onTokens={() => open('tokens', true)} />)}
            {passwordEnabled && pane('password', <PasswordTab />)}
            {personalTab && pane('personal', <PersonalNamespaceTab canSetUp={!!gitStatus?.encryption} />)}
            {canRestart && pane('server', <ServerTab />)}
            {agents?.enabled && pane('agents', <ChunkErrorBoundary label="agent settings" resetKey={namespace}><Suspense fallback={<p className="settings-description">Loading...</p>}><AgentsSettings key={namespace} ns={namespace} serverAlias={serverAlias} /></Suspense></ChunkErrorBoundary>)}
            {pages?.enabled && pane('pages', (
              <ChunkErrorBoundary label="pages settings" resetKey={namespace}>
                <Suspense fallback={<p className="settings-description">Loading...</p>}>
                  <PagesSettings key={namespace} ns={namespace} inGit={!!pages.inGit} canManage={!!canManagePages} onRestored={onPagesRestored} />
                </Suspense>
              </ChunkErrorBoundary>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// AppearanceTab owns the full three-way theme choice. The toolbar button only
// flips between dark and light, because one button cannot express three states
// without turning into a menu — so "follow my system" needs a home, and this is
// it.
function AppearanceTab({ notesFirst, onNotesFirst, preference, resolved, serverDefault, onChange }) {
  const OPTIONS = [
    { value: 'auto', label: 'Match system', hint: 'Follow your device' },
    { value: 'light', label: 'Light', hint: null },
    { value: 'dark', label: 'Dark', hint: null },
  ];

  return (
    <div className="settings-content settings-tab">
      <h4 className="settings-section-title">Theme</h4>
      <div className="theme-options" role="group" aria-label="Theme">
        {OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            className={`theme-option${preference === o.value ? ' active' : ''}`}
            onClick={() => onChange?.(o.value)}
            aria-pressed={preference === o.value}
          >
            <span className="theme-option-label">{o.label}</span>
            {o.hint && <span className="theme-option-hint">{o.hint}</span>}
          </button>
        ))}
      </div>
      <p className="settings-hint">
        Saved to your account, so it follows you to any device you sign in from.
        {preference === 'auto' && (
          // Without this the Match-system choice gives no feedback at all: the
          // screen may already be the colour the OS asked for, so clicking it
          // looks like nothing happened.
          <> Your system is currently set to <strong>{resolved}</strong>.</>
        )}
      </p>
      {serverDefault && serverDefault !== 'auto' && preference === 'auto' && (
        <p className="settings-hint">
          This server suggests <strong>{serverDefault}</strong> for people who have
          not chosen; your setting overrides it.
        </p>
      )}
      {onNotesFirst && <>
        <h4 className="settings-section-title">Layout</h4>
        <label className="nf-setting">
          <input type="checkbox" data-testid="nf-setting" checked={notesFirst} onChange={e => onNotesFirst(e.target.checked)} />
          <span>
            Notes First: open chats beside notes
            <span className="settings-hint nf-setting-hint">Saved in this browser only.</span>
          </span>
        </label>
      </>}
    </div>
  );
}

function TokensTab({ version = 0 }) {
  const [tokens, setTokens] = useState([]);
  const [name, setName] = useState('');
  const [newToken, setNewToken] = useState(null);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadTokens = useCallback(async () => {
    try {
      const data = await listTokens();
      setTokens(data || []);
    } catch (e) {
      console.error('Failed to load tokens:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadTokens(); }, [loadTokens, version]);

  const handleCreate = async () => {
    if (!name.trim()) return;
    try {
      const data = await createToken(name.trim());
      setNewToken(data.token);
      setName('');
      loadTokens();
    } catch (e) {
      alert('Failed to create token: ' + e.message);
    }
  };

  const handleRevoke = async (id, tokenName) => {
    if (!confirm(`Revoke token "${tokenName}"? Any MCP/API clients using it will stop working.`)) return;
    try {
      await revokeToken(id);
      loadTokens();
    } catch (e) {
      alert('Failed to revoke: ' + e.message);
    }
  };

  const handleCopy = () => {
    if (newToken) {
      const ta = document.createElement('textarea');
      ta.value = newToken;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="settings-content">
      {newToken && (
        <div className="token-created">
          <div className="token-created-label">Token created. Copy it now, it won't be shown again:</div>
          <div className="token-created-value" onClick={handleCopy} style={{ cursor: 'pointer' }} title="Click to copy">
            <code>{newToken}</code>
            <button onClick={(e) => { e.stopPropagation(); handleCopy(); }}>{copied ? 'Copied!' : 'Copy'}</button>
          </div>
          <button className="modal-btn token-dismiss" onClick={() => setNewToken(null)}>Dismiss</button>
        </div>
      )}

      <div className="token-create-row">
        <input
          type="text"
          className="modal-input"
          placeholder="Name, e.g. my-laptop"
          aria-label="Token name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') handleCreate(); }}
        />
        <button className="modal-btn-primary" onClick={handleCreate} disabled={!name.trim()}>Create token</button>
      </div>

      {loading ? (
        <p className="settings-muted">Loading...</p>
      ) : tokens.length === 0 ? (
        <p className="settings-muted">No tokens yet. Create one to connect the CLI, an MCP client or a script.</p>
      ) : (
        <div className="token-list">
          {tokens.map((t) => (
            <div key={t.id} className="token-item">
              <div className="token-info">
                <span className="token-name">{t.name}</span>
                <span className="token-hint">
                  mdnest_•••••{t.token_suffix || '????'}
                </span>
                <span className="token-date">Created {new Date(t.created_at).toLocaleDateString()}</span>
              </div>
              <button className="token-revoke" onClick={() => handleRevoke(t.id, t.name)} aria-label={`Revoke ${t.name}`}>Revoke</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Copies text without the async Clipboard API when that is unavailable (a LAN
// install over plain http). Returns whether the copy went through.
function copyText(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// Creates an API token for the CLI and copies it, so setting up the CLI never
// means switching to the API Tokens section and back. The token is shown once, as
// in that tab, in case the copy was blocked.
function CliTokenButton({ onCreated }) {
  const [token, setToken] = useState(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const day = new Date().toISOString().slice(0, 10);
      const data = await createToken(`CLI ${day}`);
      setToken(data.token);
      setCopied(copyText(data.token));
      if (onCreated) onCreated();
    } catch (e) {
      setError(e.message || 'Could not create a token');
    } finally {
      setBusy(false);
    }
  };

  if (token) {
    return (
      <div className="token-created cli-token-created">
        <div className="token-created-label">
          {copied
            ? 'Token created and copied. Paste it when the terminal asks for it. It will not be shown again:'
            : 'Token created. Copy it now, it will not be shown again:'}
        </div>
        <div className="token-created-value">
          <code>{token}</code>
          <button onClick={() => setCopied(copyText(token))}>{copied ? 'Copied!' : 'Copy'}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="cli-token-row">
      <button className="modal-btn-primary" onClick={create} disabled={busy}>
        {busy ? 'Creating...' : 'Create a token and copy it'}
      </button>
      {error && <span className="cli-token-error">{error}</span>}
    </div>
  );
}

// Three separate jobs, because most people arriving here need only one of
// them: install the CLI, update one that is already installed, or connect an
// installed CLI to this server (often as one more server next to others).
function CliTab({ onTokenCreated }) {
  const serverUrl = getServerUrl();
  return (
    <div className="settings-content">
      <h4 className="settings-section-title">Install</h4>
      <p className="settings-description">
        Not installed yet? This installs the CLI version this server runs.
      </p>
      <p className="settings-description cli-agent-skills-note">
        If an AI tool such as Claude Code or Codex is on your computer, the installer also
        offers to set up AI agent skills so it can use your notes. You can do this later
        with <code>mdnest agent install</code>.
      </p>
      <CodeBlock code={`curl -fsSL ${serverUrl}/cli/install.sh | bash -s -- ${serverUrl}`} />

      <h4 className="settings-section-title">Update</h4>
      <p className="settings-description">
        Already installed? The CLI never updates itself. This gets the version this server
        runs, where a plain update gets the latest release from GitHub. A CLI older than 4.8.5
        does not know <code>--server</code> and quietly updates from GitHub instead: run the
        Install command above once.
      </p>
      <CodeBlock code={`mdnest update --server ${serverUrl}`} />

      <h4 className="settings-section-title">Connect to this server</h4>
      <p className="settings-description">
        Run this, then paste a token when it asks. Servers you are already connected to stay
        connected; this adds one more. To choose its name in your paths, put one like{' '}
        <code>@work</code> before the address.
      </p>
      <CodeBlock code={`mdnest login ${serverUrl}`} />
      <CliTokenButton onCreated={onTokenCreated} />

      <h4 className="settings-section-title">Use it</h4>
      <CodeBlock code={`mdnest servers
mdnest list
mdnest read notes/todo.md
mdnest search notes "query"
echo "text" | mdnest append notes/log.md -`} />
      <p className="settings-description">
        <code>mdnest help</code> lists every command.
      </p>

      <h4 className="settings-section-title">AI tools</h4>
      <p className="settings-description">
        Let Claude Code, Codex and other AI tools use your notes. The installer offers this;
        you can also run it yourself.
      </p>
      <div className="cli-ai-tools">
        <CodeBlock label="See what is installed" code="mdnest agent status" />
        <CodeBlock label="Install" code="mdnest agent install" />
        <CodeBlock label="Remove" code="mdnest agent remove" />
      </div>
      <p className="settings-description">Or, in Claude Code, add it as a plugin:</p>
      <div className="cli-ai-tools-plugin">
        <CodeBlock code={`/plugin marketplace add mahsanamin/mdnest
/plugin install mdnest@mdnest`} />
      </div>
    </div>
  );
}

function McpTab({ onTokens }) {
  const serverUrl = getServerUrl();
  return (
    <div className="settings-content">
      <div className="settings-info-box">
        <div className="settings-info-label">Your server</div>
        <code>{serverUrl}</code>
      </div>

      <p className="settings-description">
        Using Claude Code or Codex? The CLI section is simpler: <code>mdnest agent install</code> sets
        up your AI tool without downloading anything by hand. The steps below are for other MCP
        clients, such as Claude Desktop or Cursor.
      </p>

      <div className="settings-steps">
        <div className="settings-step">
          <span className="step-num">1</span>
          <span>You need Node.js 18 or newer and git on your computer. Get the mdnest code, which includes the MCP server:</span>
        </div>
      </div>
      <CodeBlock code="git clone --depth 1 https://github.com/mahsanamin/mdnest.git" />

      <div className="settings-steps">
        <div className="settings-step">
          <span className="step-num">2</span>
          <span>Install its dependencies. The last line printed is the path you need in step 4:</span>
        </div>
      </div>
      <CodeBlock code={'cd mdnest/mcp-server && npm install && echo "$PWD/index.js"'} />

      <div className="settings-steps">
        <div className="settings-step">
          <span className="step-num">3</span>
          <span>Create an API token. <button type="button" className="settings-link-btn" onClick={onTokens}>Go to API Tokens</button></span>
        </div>
        <div className="settings-step">
          <span className="step-num">4</span>
          <span>Add this to your MCP client config (for Claude Desktop, claude_desktop_config.json). Put the path from step 2 in place of /Users/you/mdnest/mcp-server/index.js and your token in place of mdnest_yourtoken:</span>
        </div>
      </div>
      <CodeBlock code={`{
  "mcpServers": {
    "mdnest": {
      "command": "node",
      "args": ["/Users/you/mdnest/mcp-server/index.js"],
      "env": {
        "MDNEST_URL": "${serverUrl}",
        "MDNEST_TOKEN": "mdnest_yourtoken"
      }
    }
  }
}`} />

      <h4 className="settings-section-title">Available tools</h4>
      <div className="settings-tool-list">
        <div className="settings-tool"><code>list_namespaces</code> -- list mounted namespaces</div>
        <div className="settings-tool"><code>list_tree</code> -- get folder/file tree</div>
        <div className="settings-tool"><code>read_note</code> -- read a note's content</div>
        <div className="settings-tool"><code>write_note</code> -- update an existing note</div>
        <div className="settings-tool"><code>create_note</code> -- create a new note</div>
        <div className="settings-tool"><code>create_folder</code> -- create a folder</div>
        <div className="settings-tool"><code>delete_item</code> -- delete a file or folder</div>
        <div className="settings-tool"><code>move_item</code> -- move/rename a file or folder</div>
        <div className="settings-tool"><code>search_notes</code> -- search note contents</div>
      </div>
    </div>
  );
}

function ApiTab({ onTokens }) {
  const serverUrl = getServerUrl();
  return (
    <div className="settings-content">
      <p className="settings-description">
        You need an API token first. <button type="button" className="settings-link-btn" onClick={onTokens}>Go to API Tokens</button>
      </p>

      <div className="settings-info-box">
        <div className="settings-info-label">API base URL</div>
        <code>{serverUrl}/api</code>
      </div>

      <h4 className="settings-section-title">Authentication</h4>
      <CodeBlock code={`# Use your API token
curl -H "Authorization: Bearer mdnest_your_token_here" \\
  ${serverUrl}/api/namespaces`} />

      <h4 className="settings-section-title">Examples</h4>

      <CodeBlock label="List namespaces" code={`curl -H "Authorization: Bearer $TOKEN" \\
  ${serverUrl}/api/namespaces`} />

      <CodeBlock label="Get file tree" code={`curl -H "Authorization: Bearer $TOKEN" \\
  "${serverUrl}/api/tree?ns=my_notes"`} />

      <CodeBlock label="Read a note" code={`curl -H "Authorization: Bearer $TOKEN" \\
  "${serverUrl}/api/note?ns=my_notes&path=ideas/project.md"`} />

      <CodeBlock label="Create a note" code={`curl -X POST -H "Authorization: Bearer $TOKEN" \\
  -d "# New Note" \\
  "${serverUrl}/api/note?ns=my_notes&path=new-note.md"`} />

      <CodeBlock label="Search" code={`curl -H "Authorization: Bearer $TOKEN" \\
  "${serverUrl}/api/search?ns=my_notes&q=kubernetes"`} />
    </div>
  );
}

function PasswordTab() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!currentPassword) { setError('Current password is required'); return; }
    if (!newPassword) { setError('New password is required'); return; }
    if (newPassword !== confirmPassword) { setError('New passwords do not match'); return; }
    if (passwordProblem(newPassword)) { setError(passwordProblem(newPassword)); return; }

    setLoading(true);
    try {
      await changePassword(currentPassword, newUsername || '', newPassword);
      setSuccess(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div className="settings-content">
        <p className="settings-success" role="status">
          Password updated. You need to log in again.
        </p>
        <button
          className="modal-btn-primary"
          onClick={() => { localStorage.removeItem('mdnest_token'); window.location.reload(); }}
        >
          Log in again
        </button>
      </div>
    );
  }

  return (
    <div className="settings-content">
      <form onSubmit={handleSubmit} autoComplete="off">
        {error && <div className="modal-error" role="alert">{error}</div>}
        <label className="modal-label" htmlFor="settings-current-password">Current password</label>
        <input id="settings-current-password" type="password" name="current-password" className="modal-input" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" />
        <label className="modal-label" htmlFor="settings-new-username">New username (leave blank to keep the current one)</label>
        <input id="settings-new-username" type="text" name="new-username" className="modal-input" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} autoComplete="username" placeholder="Optional" />
        <label className="modal-label" htmlFor="settings-new-password">New password</label>
        <input id="settings-new-password" type="password" name="new-password" className="modal-input" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" />
        <label className="modal-label" htmlFor="settings-confirm-password">Confirm new password</label>
        <input id="settings-confirm-password" type="password" name="confirm-password" className="modal-input" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} autoComplete="new-password" />
        <div className="modal-actions">
          <button type="submit" className="modal-btn-primary" disabled={loading}>
            {loading ? 'Saving...' : 'Save changes'}
          </button>
        </div>
      </form>
    </div>
  );
}

export default Settings;

// PersonalNamespaceTab: the Git backup of your personal namespace, the
// namespace of your own that is named after your email. You choose the
// repository and its token. The token is never shown again (the server only
// reports has_credential), so its field stays blank and blank keeps it.
// Same words as the Git backup section of Admin → Namespaces.
function PersonalNamespaceTab({ canSetUp }) {
  const [backup, setBackup] = useState(null);
  const [form, setForm] = useState(null); // open while setting up or editing
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setBackup(await getMyGitBackup()); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (fn) => {
    setError(''); setBusy(true);
    try { await fn(); await load(); return true; }
    catch (e) { setError(e.message || 'That did not work'); return false; }
    finally { setBusy(false); }
  };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const fields = (b) => ({ transport: b.transport || 'https', remote_url: b.remote_url || '', username: b.username || 'oauth2', branch: b.branch || 'main', known_hosts: b.known_hosts || '', credential: '' });

  if (!backup) {
    return (
      <div className="settings-content">
        {error ? <div className="admin-error">{error}</div> : <p className="admin-hint">Loading...</p>}
      </div>
    );
  }

  const configured = !!backup.id;
  const save = async () => { if (await act(() => saveMyGitBackup(repoPayload(form)))) setForm(null); };
  const toggle = () => act(() => saveMyGitBackup({ ...repoPayload(fields(backup)), git_enabled: !backup.git_enabled }));
  const turnOff = () => {
    if (!confirm('Turn off the Git backup? The token you saved is deleted. Your notes stay in mdnest, and what was already pushed stays in the repository.')) return;
    act(() => turnOffMyGitBackup());
  };
  const syncError = backup.git_enabled && backup.last_sync_error && !backup.last_sync_error.startsWith('pending:') ? backup.last_sync_error : '';

  return (
    <div className="settings-content" data-testid="personal-namespace">
      <p className="settings-description">
        Your personal namespace is <code>{backup.namespace}</code>, a namespace of your own named after your email.
      </p>
      <section className="adm-sec" data-testid="personal-git-backup">
        <h4>Git backup</h4>
        <p className="admin-hint adm-note">
          Every change is pushed to a git repository you own, so your notes are also kept outside mdnest.
          Use a token or deploy key that can only write to that repository: mdnest keeps it encrypted and never shows it again.
        </p>
        {error && <div className="admin-error">{error}</div>}
        {!configured && !form && (canSetUp ? (
          <div className="adm-git-line">
            <span className="admin-hint">Not backed up to git.</span>
            <button className="admin-action-btn" onClick={() => setForm(fields(backup))}>Set up backup</button>
          </div>
        ) : (
          <span className="admin-hint">Not available on this server yet: an administrator must set MDNEST_ENCRYPTION_KEY first.</span>
        ))}
        {configured && !form && (
          <div className="adm-git-line">
            <code className="adm-git-repo" title={backup.remote_url}>{backup.remote_url}</code>
            <SyncState ws={backup} />
            <span className="adm-git-actions">
              <button className="admin-action-btn" onClick={() => setForm(fields(backup))} disabled={busy}>Edit</button>
              <button className="admin-action-btn" onClick={toggle} disabled={busy}>{backup.git_enabled ? 'Pause' : 'Resume'}</button>
              <button className="admin-action-btn danger" onClick={turnOff} disabled={busy}>Turn off</button>
            </span>
          </div>
        )}
        {configured && !form && syncError && (
          <div className="admin-error" data-testid="personal-git-error">
            Last sync failed: {syncError}
            {backup.last_sync_at && ` (${new Date(backup.last_sync_at).toLocaleString()})`}
          </div>
        )}
        {form && (
          <div className="adm-git-form">
            <RepoFields form={form} set={set} keepToken={backup.has_credential} />
            <div className="adm-git-row end">
              <button className="modal-btn" onClick={() => setForm(null)}>Cancel</button>
              <button className="modal-btn-primary" onClick={save} disabled={busy || !form.remote_url.trim()}>Save</button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

// ServerTab restarts the backend (superadmin only; the server enforces it).
// It is for a server that is stuck, without needing SSH. It cannot apply a
// change to docker-compose.yml or .env: Docker fixes mounts and environment
// when the container is created, so those still need `docker compose up -d`
// on the server, and the tab says so.
function ServerTab() {
  const [state, setState] = useState('idle'); // idle | confirm | restarting | failed
  const [error, setError] = useState('');

  const restart = async () => {
    setState('restarting');
    setError('');
    try {
      const before = await readBootId();
      await restartServer();
      await waitForRestart(before);
      window.location.reload();
    } catch (e) {
      setError(e.message || 'Restart failed');
      setState('failed');
    }
  };

  return (
    <div className="settings-content" data-testid="settings-server">
      <p className="settings-server-text">
        Everyone using this server is disconnected for a few seconds and then reconnects on their
        own. Saved notes are not affected.
      </p>
      <p className="settings-server-text settings-server-muted">
        A restart keeps the same mounted folders and settings. To apply a change to docker-compose.yml
        or .env, run docker compose up -d on the server instead.
      </p>
      {state === 'idle' && (
        <button type="button" className="modal-btn-primary" onClick={() => setState('confirm')}>Restart server</button>
      )}
      {state === 'confirm' && (
        <div className="modal-actions settings-server-confirm">
          <span>Restart now? Everyone is disconnected briefly.</span>
          <button type="button" className="modal-btn-primary" onClick={restart}>Restart now</button>
          <button type="button" className="modal-btn" onClick={() => setState('idle')}>Cancel</button>
        </div>
      )}
      {state === 'restarting' && (
        <p className="settings-server-text" role="status">Restarting… this page reloads when the server is back.</p>
      )}
      {state === 'failed' && (
        <>
          <div className="modal-error">{error}</div>
          <button type="button" className="modal-btn-primary" onClick={() => setState('idle')}>Back</button>
        </>
      )}
    </div>
  );
}
