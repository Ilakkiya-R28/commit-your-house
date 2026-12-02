import { useState, type FormEvent } from "react";
import { Loading } from "./Candle";
import type { Scene } from "./api";

const NAME = /^[a-z0-9-]{1,64}$/;

interface Props {
  scenes: Scene[];
  loading: boolean;
  targetSha: string | null;
  targetLabel: string;
  onPreview: (scene: string) => void;
  onSave: (name: string) => Promise<boolean>;
}

export default function Scenes({ scenes, loading, targetSha, targetLabel, onPreview, onSave }: Props) {
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const valid = NAME.test(name);
  const showError = touched && !valid;

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setTouched(true);
    if (!valid || targetSha === null) return;
    if (await onSave(name)) {
      setName("");
      setTouched(false);
    }
  }

  return (
    <div>
      {loading && scenes.length === 0 ? (
        <Loading label={"Looking for scenes\u2026"} />
      ) : scenes.length === 0 ? (
        <p className="note">No saved scenes yet. Save a moment below.</p>
      ) : (
        <ul className="scene-list">
          {scenes.map((s) => (
            <li key={s.name}>
              <span><strong>{s.name}</strong> <code>{s.sha.slice(0, 7)}</code></span>
              <button type="button" className="btn small" aria-label={`Preview scene ${s.name}`} onClick={() => onPreview(s.name)}>
                Preview
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => void submit(e)} noValidate>
        <label htmlFor="scene-name">Scene name</label>
        <input
          id="scene-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => setTouched(true)}
          aria-invalid={showError}
          aria-describedby="scene-help"
          autoComplete="off"
        />
        <p id="scene-help" className={showError ? "error-text" : "hint"}>
          {showError
            ? "Use only lowercase letters, digits and hyphens (1 to 64 characters)."
            : `Saves ${targetLabel}. Lowercase letters, digits and hyphens only.`}
        </p>
        <button type="submit" className="btn" disabled={targetSha === null}>
          Save this moment
        </button>
      </form>
    </div>
  );
}
