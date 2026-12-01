# commit-your-house
Version control for the physical world – track, compare, and restore smart-home states using Git.

## What it does

TODO

## Quick start

TODO

## Testing

Run commands from `daemon/`.

- `npm test` runs the fast suite with the dot reporter.
- `npm run test:git` runs the git-backed property and integration tests (`diff-identity`, `history`, `replay`, `read-api`, `engine.lifecycle`). They spawn many git processes, which is slow on Windows, so they are kept out of `npm test`. They run one file at a time with long timeouts. Run them before merging changes to the commit engine.

Because `replay.property.test.ts` is excluded as a whole file, its cheap pure test (Property 5) only runs under `test:git`.
## Built with Kiro

TODO
