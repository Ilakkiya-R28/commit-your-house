export default function Candle({ lit = true, small = false }: { lit?: boolean; small?: boolean }) {
  return (
    <svg
      className={`candle${lit ? " lit" : ""}${small ? " small" : ""}`}
      viewBox="0 0 24 40"
      width={small ? 18 : 32}
      height={small ? 30 : 54}
      aria-hidden="true"
      focusable="false"
    >
      <rect x="8" y="16" width="8" height="22" rx="1.5" fill="#e9dcc0" />
      <rect x="11.5" y="12" width="1" height="5" fill="#3a2a1a" />
      {lit && (
        <path
          className="flame"
          d="M12 1 C16 7 17 11 12 14 C7 11 8 7 12 1 Z"
          fill="#ffb637"
          stroke="#ffe08a"
          strokeWidth="1"
        />
      )}
    </svg>
  );
}

export function Loading({ label = "Lighting candles\u2026" }: { label?: string }) {
  return (
    <div className="loading" role="status" aria-busy="true">
      <Candle small />
      <Candle small />
      <Candle small />
      <span className="sr-only">{label}</span>
    </div>
  );
}
