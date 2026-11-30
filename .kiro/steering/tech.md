---
inclusion: always
---

# Tech

- Stack: Node 20 + TypeScript (strict), `ws` for the Home Assistant WebSocket, `simple-git`, Fastify, React + Vite, vitest, fast-check.
- All hardware access goes through the `DeviceAdapter` interface in `daemon/adapters/types.ts`.
- Everything must be testable against the simulator adapter without Docker.
