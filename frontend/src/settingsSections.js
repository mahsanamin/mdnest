// The sections of the Settings dialog, grouped, in the order they are shown.
// Which sections exist depends on the account and on what the server has
// turned on, so this is the one place that decides it (and the one place a
// unit test checks).
//
// Section ids are the old tab ids, so anything that names one keeps working.
// The labels "API Tokens", "CLI" and "Server" are also named outside the app
// (the CLI's login prompt and the docs say "Settings, then the API Tokens
// tab"), so they stay exactly as they are.
export function settingsSections({ passwordEnabled = true, personal = false, pages = false, agents = false, canRestart = false } = {}) {
  const groups = [
    {
      id: 'account',
      title: 'Your account',
      items: [
        { id: 'appearance', label: 'Appearance' },
        passwordEnabled && { id: 'password', label: 'Password' },
        { id: 'tokens', label: 'API Tokens' },
        personal && { id: 'personal', label: 'Personal namespace' },
      ],
    },
    {
      id: 'connect',
      title: 'Connect apps',
      items: [
        { id: 'cli', label: 'CLI' },
        { id: 'mcp', label: 'MCP' },
        { id: 'api', label: 'REST API' },
      ],
    },
    {
      id: 'namespace',
      title: 'This namespace',
      items: [
        pages && { id: 'pages', label: 'Pages' },
        agents && { id: 'agents', label: 'Agents' },
      ],
    },
    {
      id: 'admin',
      title: 'Admin',
      note: 'Superadmin only',
      items: [canRestart && { id: 'server', label: 'Server' }],
    },
  ];
  return groups
    .map((g) => ({ ...g, items: g.items.filter(Boolean) }))
    .filter((g) => g.items.length > 0);
}

// The section to show: the one asked for when it exists, else the first.
export function pickSection(groups, wanted) {
  const ids = groups.flatMap((g) => g.items.map((i) => i.id));
  return ids.includes(wanted) ? wanted : ids[0];
}

// The section an arrow key moves to in the section list (wraps around).
export function stepSection(groups, current, key) {
  const ids = groups.flatMap((g) => g.items.map((i) => i.id));
  const at = ids.indexOf(current);
  if (key === 'Home') return ids[0];
  if (key === 'End') return ids[ids.length - 1];
  if (key === 'ArrowDown' || key === 'ArrowRight') return ids[(at + 1) % ids.length];
  if (key === 'ArrowUp' || key === 'ArrowLeft') return ids[(at - 1 + ids.length) % ids.length];
  return current;
}
