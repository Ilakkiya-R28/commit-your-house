export default function Ghost({ speech }: { speech: string }) {
  return (
    <div className="ghost-guide">
      <svg className="ghost" viewBox="0 0 100 120" width="84" height="100" aria-hidden="true" focusable="false">
        <defs>
          <radialGradient id="gbody" cx="50%" cy="35%" r="70%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="100%" stopColor="#b9c3f2" />
          </radialGradient>
        </defs>
        <path
          d="M10 55 C10 22 30 6 50 6 C70 6 90 22 90 55 L90 108 L77 96 L64 110 L50 96 L36 110 L23 96 L10 108 Z"
          fill="url(#gbody)"
        />
        <ellipse cx="38" cy="50" rx="6" ry="9" fill="#1a1440" />
        <ellipse cx="62" cy="50" rx="6" ry="9" fill="#1a1440" />
        <circle cx="40" cy="46" r="2" fill="#fff" />
        <circle cx="64" cy="46" r="2" fill="#fff" />
        <path d="M40 70 Q50 80 60 70" stroke="#1a1440" strokeWidth="3" fill="none" strokeLinecap="round" />
        <ellipse cx="30" cy="64" rx="5" ry="3" fill="#ff9fb8" opacity="0.6" />
        <ellipse cx="70" cy="64" rx="5" ry="3" fill="#ff9fb8" opacity="0.6" />
      </svg>
      <div className="bubble" role="status" aria-live="polite">
        {speech}
      </div>
    </div>
  );
}
