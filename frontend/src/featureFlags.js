// The features a superadmin can switch while the server runs, as /api/config
// names them (backend/handlers/feature_switches.go). Small and in the main
// bundle: App.jsx uses it to follow a change in tabs that are already open.
export const LIVE_FEATURES = ['chat', 'notesFirst', 'taskBoard', 'marp', 'marpThemes', 'excalidraw', 'agentApprovals'];

// A short text that differs when anything an open tab must follow differs.
function fingerprint(cfg) {
  return JSON.stringify([cfg?.latestRelease?.version, cfg?.excalidrawLibraries, LIVE_FEATURES.map((k) => !!cfg?.[k])]);
}

// nextConfig is what the tab should use after asking the server again. It
// returns `prev` itself when nothing changed, so React skips the render. An
// answer without a version is fetchConfig's stand-in for a failed request and
// is ignored: a short outage must not turn every feature off.
export function nextConfig(prev, cfg) {
  if (!cfg?.version || fingerprint(prev) === fingerprint(cfg)) return prev;
  return cfg;
}

// withSwitches puts the values the switch API just returned into a config, so
// the tab that flipped a switch does not wait for the next poll.
export function withSwitches(cfg, features) {
  const out = { ...cfg };
  for (const f of features || []) {
    if (f.on) out[f.key] = true;
    else delete out[f.key];
  }
  return out;
}
