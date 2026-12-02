# commit-your-house
Version control for the physical world - track, compare, and restore smart-home states using Git.
## What it does
TODO
## Quick start
Run these from `daemon/`. You need Node 20+ and git. No Docker is needed: the default adapter is a simulated house.

```
npm install
npm run seed   # optional: haunt the house with ~10 demo commits and a "movie-night" scene
npm run dev    # API on http://localhost:4000
```

The UI (Vite) is expected at http://localhost:5173. The API only allows that origin through CORS.

Settings go in `.env` at the project root (copy `.env.example`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `ADAPTER` | `simulator` | `simulator` or `ha` (Home Assistant; needs `HA_URL` and `HA_TOKEN`) |
| `PORT` | `4000` | API port |
| `DATA_DIR` | `<project root>/data` | Where the runtime git repo lives (`data/house-repo`). Relative paths resolve from the project root, so `dev` and `seed` share one repo. |

Keep `HA_TOKEN` in `.env` only. It is git-ignored and never logged or committed.

Notes on the seed and the simulator:
- `npm run seed` is safe to re-run. If the `movie-night` scene already exists it does nothing and says so. Delete `data/` for a fresh start.
- The simulator keeps device state in memory, but history lives in git. On startup the simulator is restored from the latest commit in `data/`, so `npm run dev` continues where the history left off.
- Limitation: only committed state is restored. A change still inside the batch window when the process stopped is lost.
- With `ADAPTER=simulator`, `POST /api/sim/trigger {entityId, state}` flips a device (cause "user"). With any other adapter that route returns 404.
- Rewinds are always previewed (`POST /api/rewind/plan`) before they are applied (`POST /api/rewind/apply`). Locks, alarms and covers are listed as "needs approval" and are never restored automatically.

## Testing
Run commands from `daemon/`.
- `npm test` runs the fast suite with the dot reporter.
- `npm run test:git` runs the git-backed property and integration tests (`diff-identity`, `history`, `replay`, `read-api`, `engine.lifecycle`). They spawn many git processes, which is slow on Windows, so they are kept out of `npm test`. They run one file at a time with long timeouts. Run them before merging changes to the commit engine.
Because `replay.property.test.ts` is excluded as a whole file, its cheap pure test (Property 5) only runs under `test:git`.
## Built with Kiro
TODO
