import { Loading } from "./Candle";
import { AutomationIcon, GhostIcon, MixedIcon, UserIcon } from "./Icons";
import { subjectOf, type Cause, type LogEntry } from "./api";

const CAUSE_LABEL: Record<Cause, string> = {
  user: "user",
  automation: "automation",
  ghost: "ghost",
  mixed: "mixed",
};

const CAUSE_ICON: Record<Cause, JSX.Element> = {
  user: <UserIcon />,
  automation: <AutomationIcon />,
  ghost: <GhostIcon />,
  mixed: <MixedIcon />,
};

function when(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString();
}

interface Props {
  commits: LogEntry[];
  loading: boolean;
  selected: string | null;
  fresh: string | null;
  onSelect: (sha: string) => void;
}

export default function Timeline({ commits, loading, selected, fresh, onSelect }: Props) {
  if (loading && commits.length === 0) return <Loading label={"Summoning the history\u2026"} />;
  if (commits.length === 0) {
    return <p className="note">No moments yet. Flip a switch in the house and watch a tombstone rise.</p>;
  }
  return (
    <ol className="timeline">
      {commits.map((c, i) => {
        const isSel = c.sha === selected;
        return (
          <li key={c.sha} className={`tomb${c.sha === fresh ? " fresh" : ""}${isSel ? " selected" : ""}`}>
            <button
              type="button"
              className="tomb-btn"
              aria-pressed={isSel}
              aria-current={isSel ? "true" : undefined}
              onClick={() => onSelect(c.sha)}
            >
              <span className="tomb-subject">{subjectOf(c.message)}</span>
              <span className="tomb-meta">
                <span className={`badge cause-${c.cause}`}>{CAUSE_ICON[c.cause]} {CAUSE_LABEL[c.cause]}</span>
                <time dateTime={c.at}>{when(c.at)}</time>
                <code>{c.sha.slice(0, 7)}</code>
                {i === 0 && <span className="badge head">now</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
