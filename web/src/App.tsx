import { useCallback, useEffect, useRef, useState } from "react";
import Candle from "./Candle";
import Ghost from "./Ghost";
import HouseView from "./HouseView";
import Timeline from "./Timeline";
import RewindPanel from "./RewindPanel";
import Scenes from "./Scenes";
import {
  API_URL,
  ApiFailure,
  STALE_MESSAGE,
  applyRewind,
  errorText,
  getLog,
  getScenes,
  getHouse,
  resetDemo,
  planRewind,
  saveScene,
  subjectOf,
  type Entity,
  type LogEntry,
  type PlanTarget,
  type RewindPlan,
  type RewindResult,
  type Scene,
} from "./api";

interface Target {
  target: PlanTarget;
  label: string;
}

export default function App() {
  const [entities, setEntities] = useState<Entity[]>([]);
  const [housesLoading, setHouseLoading] = useState(true);
  const [simAvailable, setSimAvailable] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [justReset, setJustReset] = useState(false);
  const [commits, setCommits] = useState<LogEntry[]>([]);
  const [logLoading, setLogLoading] = useState(true);
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [scenesLoading, setScenesLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [plan, setPlan] = useState<{ planId: string; plan: RewindPlan } | null>(null);
  const [current, setCurrent] = useState<Target | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<RewindResult | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const knownShas = useRef<Set<string> | null>(null);
  const planSeq = useRef(0);

  const refreshLog = useCallback(async (): Promise<LogEntry[]> => {
    try {
      const list = await getLog(100);
      const known = knownShas.current;
      if (known !== null) {
        const added = list.find((c) => !known.has(c.sha));
        if (added) setFresh(added.sha);
      }
      knownShas.current = new Set(list.map((c) => c.sha));
      setCommits(list);
      setError((e) => (e.startsWith("I can't reach") ? "" : e));
      return list;
    } catch (err) {
      setError(errorText(err));
      return [];
    } finally {
      setLogLoading(false);
    }
  }, []);

  const refreshState = useCallback(async (): Promise<void> => {
    try {
      const house = await getHouse();
      setEntities(house.entities);
      if (house.simulator !== undefined) setSimAvailable(house.simulator);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setHouseLoading(false);
    }
  }, []);

  const refreshScenes = useCallback(async (): Promise<void> => {
    try {
      setScenes(await getScenes());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setScenesLoading(false);
    }
  }, []);

  useEffect(() => {
    // Always open at the top, with no remembered scroll position and no old rewind result.
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    window.scrollTo(0, 0);
  }, []);
  useEffect(() => {
    void refreshLog();
    void refreshState();
    void refreshScenes();
    const es = new EventSource(`${API_URL}/api/stream`);
    const onCommit = (): void => {
      void refreshLog();
      void refreshState();
    };
    es.addEventListener("commit", onCommit);
    return () => {
      es.removeEventListener("commit", onCommit);
      es.close();
    };
  }, [refreshLog, refreshState, refreshScenes]);

  const makePlan = useCallback(async (t: Target): Promise<void> => {
    const seq = ++planSeq.current;
    setCurrent(t);
    setJustReset(false);
    setPlan(null);
    setResult(null);
    setPlanLoading(true);
    try {
      const p = await planRewind(t.target);
      if (seq !== planSeq.current) return;
      setPlan(p);
      setNote(
        p.plan.actions.length === 0
          ? "The house already looks like that. Nothing to rewind."
          : "Here is the plan. Tick any approvals, then press Rewind the house.",
      );
    } catch (err) {
      if (seq !== planSeq.current) return;
      setError(errorText(err));
    } finally {
      if (seq === planSeq.current) setPlanLoading(false);
    }
  }, []);

  function selectCommit(sha: string): void {
    setSelected(sha);
    const c = commits.find((x) => x.sha === sha);
    void makePlan({ target: { sha }, label: c ? subjectOf(c.message) : sha.slice(0, 7) });
  }

  function previewScene(name: string): void {
    setSelected(null);
    void makePlan({ target: { scene: name }, label: `scene "${name}"` });
  }

  async function apply(approvals: string[]): Promise<void> {
    if (!plan || !current) return;
    setApplying(true);
    setError("");
    try {
      const r = await applyRewind(plan.planId, approvals);
      setResult(r);
      setPlan(null);
      setNote("Done! The rewind is a brand new ghost commit. Check the timeline, or pick another moment.");
      const list = await refreshLog();
      await refreshState();
      const mine = list.find((c) => c.sha === r.sha);
      if (mine) setFresh(mine.sha);
    } catch (err) {
      if (err instanceof ApiFailure && (err.status === 409 || err.code === "no_such_plan")) {
        setError(err.status === 409 ? STALE_MESSAGE : `${err.message} Re-reading the house now.`);
        await makePlan(current);
      } else {
        setError(errorText(err));
      }
    } finally {
      setApplying(false);
    }
  }

  async function onReset(): Promise<void> {
    setResetting(true);
    setError("");
    try {
      const r = await resetDemo();
      planSeq.current++;
      setPlan(null);
      setResult(null);
      setCurrent(null);
      setSelected(null);
      setPlanLoading(false);
      await refreshLog();
      await refreshState();
      setJustReset(true);
      setNote(
        r.changed.length === 0
          ? "The pretend house was already tidy. Boo-ring! Flip a switch, then pick a moment on the timeline."
          : "Hehehe, I tidied the pretend house and left new ghost footprints. Now flip a switch, or pick a moment on the timeline.",
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setResetting(false);
    }
  }
  const head = commits[0];
  const saveSha = selected ?? head?.sha ?? null;
  const saveLabel = selected ? "the selected moment" : head ? "the latest moment" : "nothing yet";

  async function onSave(name: string): Promise<boolean> {
    if (saveSha === null) return false;
    try {
      await saveScene(name, saveSha);
      setNote(`Scene "${name}" saved. Press Preview next to it to rewind there.`);
      setError("");
      await refreshScenes();
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    }
  }

  let speech: string;
  if (error) speech = "Eek! Something went bump. Read the message below, then try again.";
  else if (resetting) speech = "Shoo, shoo! Tidying the pretend house\u2026";
  else if (applying) speech = "Hold still, I'm rewinding time\u2026 no peeking!";
  else if (justReset && !plan && !result) speech = note;
  else if (planLoading) speech = "Reading the house's diary\u2026";
  else if (plan) speech = note;
  else if (result) speech = note;
  else if (selected === null && commits.length > 0) speech = "Pick a moment on the timeline. I'll show you what would change. Boo!";
  else if (commits.length === 0 && !logLoading) speech = "It's quiet\u2026 too quiet. Flip a switch in the house to make history.";
  else speech = note || "Pick a moment on the timeline.";

  return (
    <>
      <a className="skip" href="#main">Skip to the haunting</a>
      <header className="top">
        <div className="brand">
          <h1>Commit Your House</h1>
          <p className="pitch">Version control for your smart home. Flip a switch, then rewind it.</p>
        </div>
        <Ghost speech={speech} />
      </header>
      <div id="errors" className={error ? "error-box" : "sr-only"} role="alert" aria-live="polite">
        {error}
      </div>
      <main id="main">
        <section aria-labelledby="h-house" className="panel">
          <div className="panel-head">
            <h2 id="h-house">The house</h2>
            {simAvailable && (
              <button
                type="button"
                className="btn small reset"
                disabled={resetting || housesLoading}
                aria-busy={resetting}
                title="Resets the pretend house only. Real devices are never touched."
                onClick={() => void onReset()}
              >
                {resetting ? <Candle small /> : null}
                {resetting ? "Resetting\u2026" : "Reset demo"}
              </button>
            )}
          </div>
          {simAvailable && <p className="hint">&ldquo;Reset demo&rdquo; resets the pretend house only.</p>}
          {housesLoading ? (
            <p role="status" aria-busy="true">Lighting candles&hellip;</p>
          ) : (
            <HouseView
              entities={entities}
              simAvailable={simAvailable}
              onError={setError}
              onChanged={() => { setError(""); void refreshState(); void refreshLog(); }}
              onSimMissing={() => { setSimAvailable(false); setError("This house has real devices, so toggles are asleep."); }}
            />
          )}
        </section>
        <section aria-labelledby="h-time" className="panel hero">
          <h2 id="h-time">The s&eacute;ance timeline</h2>
          <p className="hint">Newest first. Press a tombstone to preview rewinding to it.</p>
          <Timeline commits={commits} loading={logLoading} selected={selected} fresh={fresh} onSelect={selectCommit} />
        </section>
        <section aria-labelledby="h-rewind" className="panel">
          <h2 id="h-rewind">Rewind</h2>
          <RewindPanel
            key={plan?.planId ?? "none"}
            plan={plan?.plan ?? null}
            planLabel={current?.label ?? ""}
            loading={planLoading}
            applying={applying}
            result={result}
            onApply={(a) => void apply(a)}
          />
        </section>
        <section aria-labelledby="h-scenes" className="panel">
          <h2 id="h-scenes">Scenes</h2>
          <Scenes
            scenes={scenes}
            loading={scenesLoading}
            targetSha={saveSha}
            targetLabel={saveLabel}
            onPreview={previewScene}
            onSave={onSave}
          />
        </section>
      </main>
    </>
  );
}
