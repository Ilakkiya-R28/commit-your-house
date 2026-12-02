import { useState } from "react";
import { Loading } from "./Candle";
import { describeState, type PlanAction, type RewindPlan, type RewindResult } from "./api";

interface Props {
  plan: RewindPlan | null;
  planLabel: string;
  loading: boolean;
  applying: boolean;
  result: RewindResult | null;
  onApply: (approvals: string[]) => void;
}

function Change({ a }: { a: PlanAction }) {
  return (
    <span className="change">
      <strong>{a.entityId}</strong>: {describeState(a.from)} <span aria-hidden="true">&rarr;</span>
      <span className="sr-only"> becomes </span> {describeState(a.to)}
    </span>
  );
}

export default function RewindPanel({ plan, planLabel, loading, applying, result, onApply }: Props) {
  // Keyed by plan identity in the parent, so approvals reset for every new plan.
  const [approved, setApproved] = useState<ReadonlySet<string>>(new Set());

  if (loading) return <Loading label={"Reading the house's past\u2026"} />;
  if (!plan) {
    return (
      <>
        {result && <ResultView result={result} />}
        <p className="note">No plan yet. Pick a moment on the timeline, or preview a scene.</p>
      </>
    );
  }
  const willApply = plan.actions.filter((a) => a.status === "will_apply");
  const needs = plan.actions.filter((a) => a.status === "needs_approval");
  const cannot = plan.actions.filter((a) => a.status === "unsupported");
  const nothing = willApply.length === 0 && approved.size === 0;

  function toggle(id: string, on: boolean): void {
    setApproved((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <div>
      <p>
        Plan to rewind to <strong>{planLabel}</strong>. Nothing has happened yet. This is only a preview.
      </p>
      {plan.actions.length === 0 && <p className="note">The house already looks exactly like that. Nothing to change.</p>}
      {willApply.length > 0 && (
        <section aria-labelledby="g-apply">
          <h3 id="g-apply">Will apply ({willApply.length})</h3>
          <ul className="plan-list">
            {willApply.map((a) => (
              <li key={a.entityId}><Change a={a} /></li>
            ))}
          </ul>
        </section>
      )}
      {needs.length > 0 && (
        <section aria-labelledby="g-needs">
          <h3 id="g-needs">Needs your approval ({needs.length})</h3>
          <ul className="plan-list">
            {needs.map((a) => (
              <li key={a.entityId} className="needs">
                <Change a={a} />
                {a.reason && <em className="reason">{a.reason}</em>}
                <label className="approve">
                  <input
                    type="checkbox"
                    checked={approved.has(a.entityId)}
                    onChange={(e) => toggle(a.entityId, e.target.checked)}
                  />
                  I approve changing {a.entityId}
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}
      {cannot.length > 0 && (
        <section aria-labelledby="g-cannot">
          <h3 id="g-cannot">Can't be undone ({cannot.length})</h3>
          <ul className="plan-list">
            {cannot.map((a) => (
              <li key={a.entityId}>
                <Change a={a} />
                {a.reason && <em className="reason">{a.reason}</em>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <button
        type="button"
        className="btn big"
        disabled={applying || nothing}
        onClick={() => onApply([...approved])}
      >
        {applying ? "Rewinding\u2026" : "Rewind the house"}
      </button>
      {applying && <Loading label={"Rewinding the house\u2026"} />}
      {nothing && !applying && plan.actions.length > 0 && (
        <p className="note">Nothing is ready to apply yet. Tick an approval above to continue.</p>
      )}
    </div>
  );
}

export function ResultView({ result }: { result: RewindResult }) {
  const group = (o: "applied" | "skipped" | "failed") => result.actions.filter((a) => a.outcome === o);
  return (
    <section className="result" aria-labelledby="g-result">
      <h3 id="g-result">The rewind is done</h3>
      {(["applied", "skipped", "failed"] as const).map((o) => (
        <div key={o}>
          <h4>{o[0]?.toUpperCase()}{o.slice(1)} ({group(o).length})</h4>
          {group(o).length > 0 && (
            <ul className="plan-list">
              {group(o).map((a) => (
                <li key={a.entityId}>
                  <strong>{a.entityId}</strong>
                  {a.error && <em className="reason"> {a.error}</em>}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
      <p>{result.tag ? `New ghost commit ${result.sha.slice(0, 7)} (${result.tag}) is on the timeline.` : "No new commit was needed."}</p>
    </section>
  );
}
