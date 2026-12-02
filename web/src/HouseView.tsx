import { useState } from "react";
import Candle from "./Candle";
import { LockedIcon, UnlockedIcon } from "./Icons";
import { ApiFailure, errorText, trigger, type Entity } from "./api";

interface Props {
  entities: Entity[];
  simAvailable: boolean;
  onError: (msg: string) => void;
  onChanged: () => void;
  onSimMissing: () => void;
}

function nameOf(id: string): string {
  return (id.split(".")[1] ?? id).replace(/_/g, " ");
}

export default function HouseView({ entities, simAvailable, onError, onChanged, onSimMissing }: Props) {
  const [busy, setBusy] = useState<string | null>(null);

  async function send(id: string, state: string, attributes?: Record<string, unknown>): Promise<void> {
    setBusy(id);
    try {
      await trigger(id, state, attributes);
      onChanged();
    } catch (err) {
      if (err instanceof ApiFailure && err.status === 404 && err.code === "not_found") {
        onSimMissing();
      } else {
        onError(errorText(err));
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="cards">
      {!simAvailable && (
        <p className="note">
          These are real devices, so I can't flip them from here. Look, but don't touch.
        </p>
      )}
      {entities.map((e) => {
        const domain = e.entityId.split(".")[0];
        const name = nameOf(e.entityId);
        const disabled = !simAvailable || busy === e.entityId;
        if (domain === "light") {
          const on = e.state === "on";
          return (
            <article className="device" key={e.entityId}>
              <Candle lit={on} />
              <h3>{name}</h3>
              <p className="state">{on ? "Glowing" : "Dark"}</p>
              <button
                type="button"
                className="btn"
                disabled={disabled}
                aria-label={`${on ? "Snuff out" : "Light"} ${name}`}
                onClick={() => void send(e.entityId, on ? "off" : "on", { brightness: on ? 0 : 150 })}
              >
                {on ? "Snuff it" : "Light it"}
              </button>
            </article>
          );
        }
        if (domain === "lock") {
          const locked = e.state === "locked";
          return (
            <article className="device" key={e.entityId}>
              <span className="padlock" aria-hidden="true">{locked ? <LockedIcon /> : <UnlockedIcon />}</span>
              <h3>{name}</h3>
              <p className="state">{locked ? "Locked" : "Unlocked"}</p>
              <button
                type="button"
                className="btn"
                disabled={disabled}
                aria-label={`${locked ? "Unlock" : "Lock"} ${name}`}
                onClick={() => void send(e.entityId, locked ? "unlocked" : "locked")}
              >
                {locked ? "Unlock" : "Lock"}
              </button>
            </article>
          );
        }
        if (domain === "climate") {
          const raw = e.attributes["temperature"];
          const temp = typeof raw === "number" ? raw : 20;
          const heating = e.state === "heat";
          const set = (t: number): Promise<void> => send(e.entityId, e.state, { temperature: t });
          return (
            <article className="device" key={e.entityId}>
              <span className="temp" aria-hidden="true">{temp}&deg;</span>
              <h3>{name}</h3>
              <p className="state">{heating ? `Heating to ${temp}\u00B0` : `Off (set to ${temp}\u00B0)`}</p>
              <div className="row">
                <button type="button" className="btn small" disabled={disabled} aria-label={`Lower ${name} by one degree`} onClick={() => void set(temp - 1)}>-</button>
                <button type="button" className="btn small" disabled={disabled} aria-label={`Raise ${name} by one degree`} onClick={() => void set(temp + 1)}>+</button>
                <button
                  type="button"
                  className="btn"
                  disabled={disabled}
                  aria-label={`Turn ${name} ${heating ? "off" : "to heat"}`}
                  onClick={() => void send(e.entityId, heating ? "off" : "heat", { temperature: temp })}
                >
                  {heating ? "Turn off" : "Heat"}
                </button>
              </div>
            </article>
          );
        }
        return (
          <article className="device" key={e.entityId}>
            <h3>{name}</h3>
            <p className="state">{e.state}</p>
          </article>
        );
      })}
    </div>
  );
}

