## Commit-Your-House

Live_Demo: https://commit-your-house.onrender.com/

Version control for the physical world - track, compare, and restore smart-home states using Git.

## Images

![The house, the timeline and the ghost guide](docs/Ui.png)

![Rewind preview: the front door needs your approval](docs/Rewind_plan.png)

![Kiro MCP summary of the house history](docs/Kiro_mcp.png)


## What it does

Commit Your House is version control for your smart home. Every device change becomes a git commit in a separate runtime repo under `data/`, labelled with its cause:

- **user**: someone flipped a switch.
- **automation**: a rule or schedule did it.
- **ghost**: the app itself did it, for example while rewinding.

You can pick any earlier moment and **preview a rewind** before anything happens. The plan lists what will be applied, what needs your approval, and what cannot be undone. Applying it creates a new commit that restores the earlier state. History is append-only: a rewind never uses `reset` or a force-push.

Locks, alarms, garage doors, ovens and anything else on the protected list are **never restored without explicit approval**. They show up in the plan as "needs your approval", and each one needs its own tick.

## Who it's for

- **Home Assistant users** who want a readable history and a safe undo for their devices.
- **Families** who want to put the house back after a busy evening.
- **Rental hosts** who reset a place between guests.
- **Caregivers** who need to see what changed and when, and restore comfortable settings.

## Quick start

You need Node 20+ and git. No Docker is needed: the default adapter is a simulated house.

Daemon (API on http://localhost:4000):

```
cd daemon
npm install
npm run seed   # optional: about 10 demo commits and a "movie-night" scene
npm run dev
```

Web UI (in a second terminal):

```
cd web
npm install
npm run dev
```

Open http://localhost:5173.

The simulator is the default. To use Home Assistant instead, copy `.env.example` to `.env` at the project root and set:

```
ADAPTER=ha
HA_URL=http://localhost:8123
HA_TOKEN=your-long-lived-access-token
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `ADAPTER` | `simulator` | `simulator` or `ha` |
| `HA_URL` | `http://localhost:8123` | Home Assistant address (only with `ADAPTER=ha`) |
| `HA_TOKEN` | empty | Long-lived access token (only with `ADAPTER=ha`) |
| `PORT` | `4000` | API port |
| `HOST` | `0.0.0.0` | Address the daemon listens on |
| `CORS_ORIGIN` | `http://localhost:5173` | Allowed browser origin(s), comma-separated. Empty means same-origin only |
| `DATA_DIR` | `<project root>/data` | Where the runtime git repo lives (`data/house-repo`) |

`.env` is git-ignored. The token is never logged or committed.

Simulator notes:
- `npm run seed` is safe to re-run. If the `movie-night` scene already exists it does nothing. Delete `data/` for a fresh start.
- The simulator keeps device state in memory, but history lives in git. On startup it is restored from the latest commit, so `npm run dev` continues where the history left off.
- The UI shows a "Reset demo" button with the simulator. It restores the pretend house and records the reset as new ghost commits.
- `POST /api/sim/trigger` and `POST /api/sim/reset` exist only with `ADAPTER=simulator`.

## How it works

- **Adapter** (`daemon/adapters/`): every device goes through the `DeviceAdapter` interface (`getAllStates`, `onChange`, `applyState`). There is a simulator adapter and a Home Assistant adapter that talks to the WebSocket API.
- **Commit engine** (`daemon/commit-engine/`): batches state changes, writes one JSON file per entity under `house/`, and commits them with the cause in the message. It also reads history: log and diff between two commits. Secrets are redacted before anything is written.
- **Time-travel** (`daemon/time-travel/`): builds a rewind plan from two points in history, applies a stored plan through the adapter, and records the result as a new ghost commit. Scenes are named bookmarks on a commit. A plan that no longer matches the house is rejected as stale.
- **Safety policy** (`daemon/safety/`): decides which entities are protected. Protected entities are never auto-restored.
- **API** (`daemon/api/`, Fastify): `GET /api/state`, `/api/log`, `/api/diff/:a/:b`, `/api/scenes`, `/api/stream` (server-sent events), `POST /api/rewind/plan` and `POST /api/rewind/apply`. Apply uses only the plan stored by the server, never one sent by the client.
- **UI** (`web/`, React + Vite): the house view, a timeline of commits, the rewind preview with per-item approvals, and scenes, guided by a friendly ghost.

## Deploy

The `Dockerfile` builds one service. It builds the web UI first (`web/`, Vite), then installs the daemon (`daemon/`) and starts it with `tsx`. The daemon serves the UI at `/` and the API under `/api`, so the browser uses one origin and needs no CORS setup.

```
docker build -t commit-your-house .
docker run -p 4000:4000 commit-your-house
```

Open http://localhost:4000. Hosts such as Render or Railway can build the same `Dockerfile`. They set `PORT` themselves, and the daemon reads it.

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `ADAPTER` | `simulator` | `simulator` or `ha` |
| `PORT` | `4000` | Port the daemon listens on |
| `HOST` | `0.0.0.0` | Address the daemon listens on |
| `DATA_DIR` | `/tmp/house-data` | Where the runtime git repo lives |
| `WEB_DIST` | `/app/web/dist` | Built web UI to serve. Unset uses `web/dist` when it exists |
| `CORS_ORIGIN` | `http://localhost:5173` | Allowed origin(s), comma-separated. Not needed when the UI is served by the daemon |
| `HA_URL` | none | Home Assistant address (only with `ADAPTER=ha`) |
| `HA_TOKEN` | none | Long-lived access token (only with `ADAPTER=ha`). Set it as a host secret, never in the image |
| `VITE_API_URL` | unset | Build-time only. API base URL for the web build. Unset means same origin in production and `http://localhost:4000` in dev |

- **Health check:** point the host at `GET /api/health`. It returns `{"ok":true}` and needs no auth.
- **Ephemeral data:** `DATA_DIR=/tmp/house-data` is wiped on every redeploy, so history resets. With `ADAPTER=simulator` the daemon seeds the demo history and the `movie-night` scene again when it starts with an empty repo. It never auto-seeds with `ADAPTER=ha`.
- **Live demo:** the hosted demo uses the simulator, not real devices.

## Testing

Run commands from `daemon/`.

- `npm test` runs the fast suite with the dot reporter (`npm run test:fast` is an alias). It still includes some time-travel property tests that use real git, so a full run can take several minutes on Windows.
- `npm run test:git` runs the slowest git-backed property and integration tests (`diff-identity`, `history`, `replay`, `read-api`, `engine.lifecycle`). They spawn many git processes, which is slow on Windows, so they live apart and run one file at a time with long timeouts. Run them before merging changes to the commit engine.

## Built with Kiro

- **Specs** for event-capture, commit-engine and time-travel in `.kiro/specs/`, each with requirements, design and tasks.
- **Steering docs** in `.kiro/steering/` for the tech stack, the safety rules and the product tone.
- **Hook** (`.kiro/hooks/`): runs the fast tests when a file in the commit engine, time-travel or safety folders is saved.
- **Custom agent** (`.kiro/agents/device-adapter-builder.json`): generates a new device adapter and its tests, and never touches the safety policy.
- **MCP** (`.kiro/settings/mcp.json`): a git server pointed at `data/house-repo` so Kiro can read the house history. Write tools are disabled.
- **Property-based tests** with fast-check for the serializer, the commit engine, plan building and the safety invariants.

## Limitations

- A rewind restores **device settings**. It cannot undo physical events, such as a door that was opened or a kettle that boiled.
- Only committed state is restored. A change inside the batch window when the process stops is lost.
- Protected devices are restored only when you approve each one.
- Tested with the simulator. The Home Assistant adapter is included, but it has not been verified against a live Home Assistant install, and real devices depend on what your setup lets the app change.

## License

MIT. See [LICENSE](LICENSE).
