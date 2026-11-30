---
inclusion: always
---

# Product

Commit Your House is "version control for your smart home".

- Every device state change becomes a git commit in a separate runtime repo under `data/`.
- Core rule: history is append-only. Rewind creates a new commit that restores an earlier state. It never uses `reset` or force-push.
- UI tone: spooky and mischievous, with a friendly ghost guide. The UI must always be clear about what to click next.
