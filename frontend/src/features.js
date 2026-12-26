// The list behind the Features screen (components/FeaturesScreen.jsx): every
// mdnest feature a user might look for, whether it is on for this install, how
// to use it, and how to turn it on when it is off.
//
// Whether a feature is on comes only from /api/config, the same answer the
// backend already gives the rest of the app. A feature the config does not
// report (the MCP server, git backup) is marked 'server' rather than guessed.
//
// `guide` names a page and heading on https://mdnest.dev/docs. The website
// builds those pages from this repo's docs/ folder, and features-guide-links
// test checks each heading exists, so a renamed heading fails the test.

const DOCS = 'https://mdnest.dev/docs';

// What a superadmin can switch comes first, and the long always-on list last,
// so nobody scrolls past twelve "On" rows to find a switch.
export const GROUPS = [
  { id: 'switch', title: 'Features you can turn on and off' },
  { id: 'optional', title: 'Optional, set up on the server' },
  { id: 'team', title: 'Team features' },
  { id: 'core', title: 'Included in every install' },
];

// groupTitle: only a superadmin has the switches, so nobody else is told
// "you can".
export function groupTitle(group, canSwitch) {
  return group.id === 'switch' && !canSwitch ? 'Features a superadmin can turn on and off' : group.title;
}

// everyone picks the wording before a feature goes off: on a single-user
// install there is no "everyone".
const everyone = (c, many, solo) => (c.authMode === 'single' ? solo : many);

// label: what WRITING.md calls a feature the basic install does not turn on.
const OPTIONAL = 'Optional';
const TEAM = 'Needs team setup';

const on = () => 'on';
const flag = (v) => (v ? 'on' : 'off');

export const FEATURES = [
  // Included in every install: no setting, so always on.
  {
    id: 'notes', group: 'core', name: 'Notes and editors', status: on,
    how: 'Create a note with the + button in the sidebar. Switch between the Live editor and the Basic text editor from the toolbar. Notes save as you type.',
    guide: { doc: 'user-guide', heading: 'editing' },
  },
  {
    id: 'folders', group: 'core', name: 'Folders and the file tree', status: on,
    how: 'Right-click a folder in the sidebar to add a note or folder inside it, rename it, or drag files and folders to move them.',
    guide: { doc: 'user-guide', heading: 'creating-notes-and-folders' },
  },
  {
    id: 'search', group: 'core', name: 'Search', status: on,
    how: 'Type in the search box at the top of the sidebar to find notes by name and content in the current workspace.',
    guide: { doc: 'user-guide', heading: 'the-sidebar' },
  },
  {
    id: 'history', group: 'core', name: 'Note history', status: on,
    how: 'Right-click a note and choose History to see earlier versions and restore one. The versions come from git backup, so a workspace without it has none.',
    guide: { doc: 'user-guide', heading: 'in-app-history-v370-fastest' },
  },
  {
    id: 'links', group: 'core', name: 'Links between notes', status: on,
    how: 'Type [[ and a note name to link to another note. Copy a heading\'s link to point at one section.',
    guide: { doc: 'user-guide', heading: 'wikilinks-and-internal-links-v3115' },
  },
  {
    id: 'mermaid', group: 'core', name: 'Mermaid diagrams', status: on,
    how: 'Write a code block with the language mermaid and it is drawn as a diagram in the Live editor and the preview.',
    guide: { doc: 'user-guide', heading: 'mermaid-diagrams' },
  },
  {
    id: 'images', group: 'core', name: 'Images', status: on,
    how: 'Paste an image or drag it into a note. It is uploaded and linked in the text.',
    guide: { doc: 'user-guide', heading: 'image-upload' },
  },
  {
    id: 'checkboxes', group: 'core', name: 'Task checkboxes', status: on,
    how: 'Write - [ ] at the start of a line to make a checkbox you can tick in the Live editor.',
    guide: { doc: 'user-guide', heading: 'task-checkboxes' },
  },
  {
    id: 'stickies', group: 'core', name: 'Stickies', status: on,
    how: 'Open Stickies from the toolbar to keep short private notes next to whatever you are reading.',
    guide: { doc: 'user-guide', heading: 'stickies-v450' },
  },
  {
    id: 'transfer', group: 'core', name: 'Move, copy and download', status: on,
    how: 'Right-click a note or folder to move or copy it, also to another workspace, or download a folder as a zip file.',
    guide: { doc: 'user-guide', heading: 'moving-copying-and-downloading-v470' },
  },
  {
    id: 'appearance', group: 'core', name: 'Light and dark theme', status: on,
    how: 'Pick light, dark or follow your system in Settings, under Appearance.',
    guide: { doc: 'user-guide', heading: 'appearance-v430' },
  },
  {
    id: 'cli', group: 'core', name: 'Command line (CLI) for you and your AI agents', status: on,
    how: 'Install the mdnest CLI from Settings, under CLI, and create a token. Your coding agents can then read and update the same notes.',
    guide: { doc: 'cli', heading: '' },
  },

  // Optional: a setting turns it on or off.
  {
    id: 'chat', group: 'switch', key: 'chat', name: 'Chats', status: (c) => flag(c.chat),
    how: 'Any note can be a chat. People write in it from the browser and agents post from the CLI or MCP. Open Chats from the toolbar.',
    guide: { doc: 'chat', heading: '' },
    offText: (c) => everyone(c, 'Everyone on this server loses', 'You lose') + ' the Chats view, and agents can no longer read or post in chats. The chats stay saved as notes.'
      + (c.notesFirst ? ' Notes First goes off with it, and comes back when Chats is on again.' : ''),
  },
  {
    id: 'notes-first', group: 'switch', key: 'notesFirst', label: OPTIONAL, name: 'Notes First layout', status: (c) => flag(c.notesFirst),
    how: 'A preview layout that puts each workspace\'s chats beside your notes. Each person can switch back to the classic layout in Settings.',
    guide: { doc: 'chat', heading: 'notes-first-optional-preview' },
    needs: (c) => (c.chat ? '' : 'Needs Chats to be on first.'),
    offText: (c) => everyone(c, 'Everyone on this server goes', 'You go') + ' back to the classic layout. Notes, chats and name colors are kept.',
  },
  {
    id: 'task-board', group: 'switch', key: 'taskBoard', label: OPTIONAL, name: 'Task board', status: (c) => flag(c.taskBoard),
    how: 'Shows the - [ ] checkboxes in your notes as cards on a board, one column per status. Open it from the toolbar.',
    guide: { doc: 'user-guide', heading: 'task-board' },
    offText: (c) => everyone(c, 'Everyone on this server loses', 'You lose') + ' the task board. The tasks stay in the notes as checkboxes, and the board columns are kept.',
  },
  {
    id: 'slides', group: 'switch', key: 'marp', label: OPTIONAL, name: 'Slides (Marp)', status: (c) => flag(c.marp),
    how: 'A note with marp: true at the top shows as a slide deck you can present. Create one with New slides in the sidebar.',
    guide: { doc: 'setup', heading: 'all-settings' },
    offText: (c) => everyone(c, 'Everyone on this server sees', 'You see') + ' slide decks as plain notes. The notes are kept.'
      + (c.marpThemes ? ' Shared slide themes go off with it, and come back when Slides is on again.' : ''),
  },
  {
    id: 'slide-themes', group: 'switch', key: 'marpThemes', label: OPTIONAL, name: 'Shared slide themes', status: (c) => flag(c.marpThemes),
    how: 'A superadmin keeps a set of slide themes that every deck can use by name.',
    guide: { doc: 'setup', heading: 'all-settings' },
    needs: (c) => (c.marp ? '' : 'Needs Slides to be on as well.'),
    offText: () => 'Slide decks on this server stop using the shared themes. The themes are kept.',
  },
  {
    id: 'drawings', group: 'switch', key: 'excalidraw', label: OPTIONAL, name: 'Drawings (Excalidraw)', status: (c) => flag(c.excalidraw),
    how: 'Create a drawing from the sidebar. It is saved as a .excalidraw.md file and can be shown inside a note.',
    guide: { doc: 'excalidraw', heading: '' },
    offText: (c) => everyone(c, 'Everyone on this server sees', 'You see') + ' drawings as plain text. The drawing files are kept.',
  },
  {
    id: 'pages', group: 'optional', label: OPTIONAL, name: 'HTML pages', status: (c) => flag(c.pages?.enabled),
    how: 'Publish a view-only HTML page, such as a report or a dashboard, into a folder. Drop the files on the folder or publish from the CLI.',
    guide: { doc: 'setup', heading: 'html-pages-optional' },
    enable: ['ENABLE_PAGES=true'],
    detail: (c) => (c.pages?.enabled ? (c.pages.scripts ? 'Pages run their scripts here (script mode).' : 'Pages show without running scripts here (static mode).') : ''),
    note: 'Not available when the server runs several backend copies (MDNEST_ROLE=app).',
    restart: 'Pages need their own storage folder, and script mode its own address, which are set up when the server starts.',
  },
  {
    id: 'agents', group: 'optional', label: OPTIONAL, name: 'Workspace agents', status: (c) => flag(c.agents?.enabled),
    how: 'Namespace admins define named agents as notes under Agents/. People ask them from a note or a chat.',
    guide: { doc: 'cli', heading: 'named-workspace-agents-optional-server-enable_agentstrue' },
    enable: ['ENABLE_AGENTS=true'],
    needs: (c) => (c.chat ? '' : 'Asking an agent from a note also needs Chats to be on.'),
    restart: 'The rule that only workspace admins may change an agent, and the calls agents are working on, are set up when the server starts.',
  },
  {
    id: 'approvals', group: 'switch', key: 'agentApprovals', label: 'Optional, experimental', name: 'Agent approvals', status: (c) => flag(c.agentApprovals),
    how: 'When Claude Code or Codex asks for permission, the question shows as a card in mdnest and you press Allow or Deny. Each machine has to opt in.',
    guide: { doc: 'chat', heading: 'agent-approvals-experimental-off-by-default' },
    offText: (c, waiting) => everyone(c, 'Everyone on this server stops', 'You stop') + ' getting agent questions here, and agents ask in their own terminal instead. Notes and chats are kept. '
      + (waiting === 0 ? 'No requests are waiting now.'
        : waiting === 1 ? '1 request is waiting now and will be dropped.'
          : `${waiting} requests are waiting now and will be dropped.`),
  },
  {
    id: 'mcp', group: 'optional', label: OPTIONAL, name: 'MCP server', status: () => 'server',
    how: 'Lets AI clients that speak MCP (Claude Desktop, Claude Code and others) read and write your notes. It runs as its own small service next to mdnest.',
    guide: { doc: 'mcp', heading: '' },
    enable: ['ENABLE_MCP=true'],
    restart: 'It is a separate service that setup.sh adds next to mdnest.',
  },
  {
    id: 'git-backup', group: 'optional', label: OPTIONAL, name: 'Git backup', status: () => 'server',
    how: 'Saves the notes folder to a git remote you choose, on a schedule. It is set up by whoever runs the server.',
    guide: { doc: 'setup', heading: 'git-sync' },
  },

  // Needs team setup: multi-user mode with Postgres and a sign-in provider.
  {
    id: 'multi-user', group: 'team', label: TEAM, name: 'Team accounts and access', status: (c) => flag(c.authMode === 'multi'),
    how: 'Several people sign in with their own account. Admins choose who can read or edit each workspace or folder.',
    guide: { doc: 'setup', heading: 'multi-user-mode' },
    enable: ['AUTH_MODE=multi', 'POSTGRES_PASSWORD=choose-a-strong-password'],
  },
  {
    id: 'collab', group: 'team', label: TEAM, name: 'Presence and comments', status: (c) => flag(c.liveCollab),
    how: 'See who else has a note open, and leave comments beside the text with threaded replies.',
    guide: { doc: 'user-guide', heading: 'live-collaboration' },
    enable: ['ENABLE_LIVE_COLLAB=true'],
    needs: (c) => (c.authMode === 'multi' ? '' : 'Needs Team accounts first.'),
    restart: 'Shared notes and their connections are set up when the server starts, and could hold text that is not saved yet.',
  },
  {
    id: 'shared-editing', group: 'team', label: TEAM, name: 'Shared editing', status: (c) => flag(c.sharedEditing),
    how: 'People in the same note edit one shared copy in the Live editor, so nobody\'s typing is lost.',
    guide: { doc: 'user-guide', heading: 'live-collaboration' },
    enable: ['SHARED_EDITING=true'],
    needs: (c) => (c.liveCollab ? '' : 'Needs Presence and comments first.'),
    note: 'On by default once presence and comments are on, on a server with one backend.',
  },
  {
    id: 'sso', group: 'team', label: TEAM, name: 'Company sign-in (SSO)', status: (c) => flag(c.userProvider === 'sso' || c.userProvider === 'firebase'),
    how: 'People sign in with your company account (Google, Okta or another OIDC provider) instead of a separate password.',
    guide: { doc: 'sso-setup', heading: '' },
    enable: ['USER_PROVIDER=sso'],
    needs: (c) => (c.authMode === 'multi' ? '' : 'Needs Team accounts first.'),
  },
];

export function guideUrl(guide) {
  return `${DOCS}/${guide.doc}${guide.heading ? `#${guide.heading}` : ''}`;
}

// The prompt a person copies into an AI session that can reach the server, to
// turn on a feature that has no switch. It names the exact settings and how to apply them.
export function enablePrompt(feature) {
  const lines = (feature.enable || []).join(' and ');
  return `In my mdnest install, turn on ${feature.name}. `
    + `Set ${lines} in mdnest.conf, then run ./mdnest-server rebuild. `
    + 'If this install has no mdnest.conf (plain Docker Compose or Helm), set the same values in the backend container\'s environment and restart it. '
    + `Follow the guide at ${guideUrl(feature.guide)} and tell me if anything else is needed. `
    + 'When it is done, run mdnest features to check it shows as on.';
}

// rows returns the features with their state for this install's config.
// state: 'on' | 'off' | 'server' (not reported by the config).
export function featureRows(config) {
  const c = config || {};
  return FEATURES.map((f) => {
    const state = f.status(c);
    return {
      ...f,
      state,
      needsText: f.needs ? f.needs(c) : '',
      detailText: f.detail ? f.detail(c) : '',
      url: guideUrl(f.guide),
      restartText: f.restart ? `Set in the config file, needs a restart. ${f.restart}` : '',
      prompt: f.enable && state !== 'on' ? enablePrompt(f) : '',
    };
  });
}
