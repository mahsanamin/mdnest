import { useMemo } from 'react';
import { Marked } from 'marked';
import { sanitizeHtml } from '../sanitize.js';
import { whatsNewUrl } from '../whatsNew.js';
import { CloseButton, useEscapeToClose } from './DialogClose.jsx';

// ReleaseNotesModal — surfaces what's new in the latest GitHub release of
// mdnest. The backend's updates checker fetches the release JSON once per
// 24h; this component just renders what's in `latestRelease` from
// /api/config so the user can decide whether they care to update.
//
// Markdown rendering uses a fresh Marked instance (gfm + breaks), separate
// from the note Preview renderer so it can't be affected by future changes
// to that pipeline. The rendered HTML is sanitized (DOMPurify) before it is
// injected, since marked passes raw HTML through untouched.
//
// The dialog also links to the website's What's New page (whatsNew.js), which
// shows the same releases with screenshots and how to turn each feature on.
// Nothing is requested from that site until the person clicks the link.
export default function ReleaseNotesModal({ release, runningVersion, onClose, onDismiss }) {
  useEscapeToClose(onClose, { enabled: !!release });
  const html = useMemo(() => {
    if (!release || !release.notes) return '';
    try {
      const inst = new Marked({ breaks: true, gfm: true });
      return sanitizeHtml(inst.parse(release.notes));
    } catch {
      return '';
    }
  }, [release]);

  if (!release) return null;
  const title = release.name || `v${release.version}`;
  const published = release.publishedAt ? new Date(release.publishedAt).toLocaleDateString() : '';
  const whatsNew = whatsNewUrl(release, runningVersion);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal release-notes-modal" role="dialog" aria-modal="true" aria-label="What's new" onClick={(e) => e.stopPropagation()}>
        <CloseButton corner onClick={onClose} />
        <h3>What's new in {title}</h3>
        <div className="release-notes-meta">
          <span>You're on <strong>v{runningVersion}</strong></span>
          <span aria-hidden="true">→</span>
          <span>Latest: <strong>v{release.version}</strong>{published ? ` (${published})` : ''}</span>
        </div>

        {html ? (
          <div
            className="release-notes-body"
            // Sanitized marked output (see useMemo above). release.notes is
            // GitHub's release body, rendered then scrubbed before injection.
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <div className="admin-hint">No release notes were published with this version.</div>
        )}

        <div className="admin-form-row release-notes-footer">
          <button type="button" onClick={onDismiss} title="Hide this notice until a newer version is released">
            Don't remind me about this version
          </button>
          <div className="release-notes-actions">
            <button type="button" onClick={onClose}>Done</button>
            {release.url && (
              <a className={whatsNew ? 'release-notes-link secondary' : 'release-notes-link'} href={release.url} target="_blank" rel="noopener noreferrer">
                View on GitHub →
              </a>
            )}
            {whatsNew && (
              <a
                className="release-notes-link"
                data-testid="release-whats-new"
                href={whatsNew}
                target="_blank"
                rel="noopener noreferrer"
                title="Opens mdnest.dev: each release with screenshots and how to turn its features on"
              >
                See it with screenshots →
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
