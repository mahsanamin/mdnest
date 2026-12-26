import { useState, useEffect, useCallback } from 'react';
import {
  adminListUsers,
  adminListGrants,
  adminCreateGrant,
  adminUpdateGrant,
  adminDeleteGrant,
  adminListNamespaceAdmins,
  adminListGroups,
  adminListGroupMembers,
  adminListGroupGrants,
} from '../api.js';
import { shareCandidates, reachesFromAbove } from '../adminDirectory.js';
import { CloseButton, useEscapeToClose } from './DialogClose.jsx';

function ShareDialog({ namespace, path, isSuperAdmin = false, onClose }) {
  const [grants, setGrants] = useState([]);
  const [users, setUsers] = useState([]);
  const [nsAdmins, setNsAdmins] = useState([]);
  // Everything that reaches this folder from above: every grant the caller
  // can see, and (superadmin only, as on the server) groups.
  const [wider, setWider] = useState({ grants: [], groups: [], groupMembers: {}, groupGrants: {}, complete: false });
  const [loading, setLoading] = useState(true);
  const [addUserId, setAddUserId] = useState('');
  const [addPermission, setAddPermission] = useState('write');
  const [error, setError] = useState('');

  const displayPath = path || '/';

  const loadGrants = useCallback(async () => {
    try {
      // A failed read leaves the list incomplete, and then the dialog must
      // not say that no one else has access.
      let complete = isSuperAdmin;
      const soft = (p) => p.catch(() => { complete = false; return []; });
      const [data, all, groups] = await Promise.all([
        adminListGrants({ namespace, path: displayPath }),
        soft(adminListGrants({})),
        isSuperAdmin ? soft(adminListGroups()) : Promise.resolve([]),
      ]);
      const gs = groups || [];
      const [members, ggrants] = await Promise.all([
        Promise.all(gs.map((g) => soft(adminListGroupMembers(g.id)))),
        Promise.all(gs.map((g) => soft(adminListGroupGrants(g.id)))),
      ]);
      const groupMembers = {};
      const groupGrants = {};
      gs.forEach((g, i) => { groupMembers[g.id] = members[i] || []; groupGrants[g.id] = ggrants[i] || []; });
      setGrants(data);
      setWider({ grants: all || [], groups: gs, groupMembers, groupGrants, complete });
    } catch (e) {
      console.error(e);
    }
  }, [namespace, displayPath, isSuperAdmin]);

  useEffect(() => {
    Promise.all([
      adminListUsers().then(setUsers),
      adminListNamespaceAdmins(namespace).then((a) => setNsAdmins(a || []), () => setNsAdmins([])),
      loadGrants(),
    ]).finally(() => setLoading(false));
  }, [loadGrants, namespace]);

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!addUserId) return;
    setError('');
    try {
      await adminCreateGrant(parseInt(addUserId), namespace, displayPath, addPermission);
      setAddUserId('');
      await loadGrants();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleTogglePermission = async (grant) => {
    const newPerm = grant.permission === 'write' ? 'read' : 'write';
    try {
      await adminUpdateGrant(grant.id, newPerm);
      await loadGrants();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleRevoke = async (grant) => {
    if (!confirm(`Remove ${grant.username}'s access to ${displayPath}?`)) return;
    try {
      await adminDeleteGrant(grant.id);
      await loadGrants();
    } catch (err) {
      setError(err.message);
    }
  };

  // Everyone who has no grant on this exact path and is not an admin of this
  // namespace, superadmins and admins of other namespaces included: none of
  // them can open the folder until given access.
  const availableUsers = shareCandidates({ users, grants, nsAdmins: { [namespace]: nsAdmins }, namespace, path: displayPath });
  const above = reachesFromAbove({ users, nsAdmins: { [namespace]: nsAdmins }, namespace, path: displayPath, ...wider });
  const shownPath = displayPath.replace(/^\/+/, '');

  useEscapeToClose(onClose);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal share-dialog" role="dialog" aria-modal="true" aria-label="Manage access" onClick={(e) => e.stopPropagation()}>
        <div className="share-header">
          <div>
            <h3>Manage Access</h3>
            <div className="share-path">
              <span className="share-ns">{namespace}</span>
              <span className="share-sep">/</span>
              <span>{shownPath === '' ? '(entire namespace)' : shownPath}</span>
            </div>
          </div>
          <CloseButton onClick={onClose} />
        </div>

        {error && <div className="share-error">{error}</div>}

        <div className="share-body">
          {loading ? (
            <div className="share-loading">Loading...</div>
          ) : (
            <>
              {grants.length > 0 ? (
                <div className="share-grants">
                  {grants.map((g) => (
                    <div key={g.id} className="share-grant-row">
                      <div className="share-grant-user">
                        <div className="share-avatar" style={{ backgroundColor: 'var(--accent)' }}>
                          {g.username.slice(0, 1).toUpperCase()}
                        </div>
                        <span className="share-username">{g.username}</span>
                      </div>
                      <div className="share-grant-actions">
                        <button
                          className={`share-perm-btn ${g.permission}`}
                          onClick={() => handleTogglePermission(g)}
                          title={`Click to switch to ${g.permission === 'write' ? 'read' : 'write'}`}
                        >
                          {g.permission === 'write' ? 'Can edit' : 'Can view'}
                        </button>
                        <button className="share-revoke-btn" onClick={() => handleRevoke(g)} title="Remove access">
                          x
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="share-empty">{above.length || above.groups.length || !wider.complete ? 'No one has access given on this folder itself.' : 'No one has access to this folder yet.'}</div>
              )}

              {(above.length > 0 || above.groups.length > 0) && (
                <div className="share-above">
                  <div className="share-above-title">{displayPath === '/' ? 'Can also open it' : 'Can already open it from above'}</div>
                  {above.map((a) => (
                    <div key={a.user.id} className="share-above-row">
                      <span className="share-username">{a.user.username}</span>
                      <span className="share-above-why">{a.label}</span>
                    </div>
                  ))}
                  {above.groups.map((g) => (
                    <div key={g.name} className="share-above-row">
                      <span className="share-username">Everyone in the group {g.name}</span>
                      <span className="share-above-why">{g.label}, including company sign-in group {g.idp.join(', ')}</span>
                    </div>
                  ))}
                </div>
              )}
              {!wider.complete && (
                <div className="share-hint" data-testid="share-incomplete">
                  {isSuperAdmin ? 'Part of the access list could not be loaded, so people may reach this folder in ways not shown here.' : 'People may also reach this folder through groups, which only a superadmin can see.'}
                </div>
              )}

              {availableUsers.length > 0 && (
                <form className="share-add-form" onSubmit={handleAdd}>
                  <select value={addUserId} onChange={(e) => setAddUserId(e.target.value)}>
                    <option value="">Add a person...</option>
                    {availableUsers.map((u) => (
                      <option key={u.id} value={u.id}>{u.username} ({u.email})</option>
                    ))}
                  </select>
                  <select value={addPermission} onChange={(e) => setAddPermission(e.target.value)}>
                    <option value="write">Can edit</option>
                    <option value="read">Can view</option>
                  </select>
                  <button type="submit" disabled={!addUserId}>Share</button>
                </form>
              )}

              <div className="share-hint">
                Access given here covers this {displayPath === '/' ? 'namespace' : 'folder'} and everything inside it. Admins of {namespace} can always open it; anyone else, a superadmin included, needs access given here or above.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default ShareDialog;
