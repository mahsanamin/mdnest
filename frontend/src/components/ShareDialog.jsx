import { useState, useEffect, useCallback } from 'react';
import {
  adminListUsers,
  adminListGrants,
  adminCreateGrant,
  adminUpdateGrant,
  adminDeleteGrant,
  adminListNamespaceAdmins,
} from '../api.js';
import { shareCandidates } from '../adminDirectory.js';
import { CloseButton, useEscapeToClose } from './DialogClose.jsx';

function ShareDialog({ namespace, path, onClose }) {
  const [grants, setGrants] = useState([]);
  const [users, setUsers] = useState([]);
  const [nsAdmins, setNsAdmins] = useState([]);
  const [loading, setLoading] = useState(true);
  const [addUserId, setAddUserId] = useState('');
  const [addPermission, setAddPermission] = useState('write');
  const [error, setError] = useState('');

  const displayPath = path || '/';

  const loadGrants = useCallback(async () => {
    try {
      const data = await adminListGrants({ namespace, path: displayPath });
      setGrants(data);
    } catch (e) {
      console.error(e);
    }
  }, [namespace, displayPath]);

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
              <span>{displayPath === '/' ? '(entire namespace)' : displayPath}</span>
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
                <div className="share-empty">No one has specific access to this path yet.</div>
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
