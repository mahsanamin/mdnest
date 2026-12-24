// A single bot with a clear silhouette at toolbar and sidebar sizes.
export default function AgentDenIcon({ size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="agent-den-icon">
      <path d="M12 6V3M2 12v3m20-3v3" />
      <circle cx="12" cy="3" r="1" fill="currentColor" />
      <rect className="agent-den-face" x="4" y="6" width="16" height="14" rx="5" />
      <path d="M9 11v2m6-2v2m-5 3h4" />
    </svg>
  );
}
