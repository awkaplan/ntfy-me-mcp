# Development

Use Node 24 and `npm ci`. Run `npm run typecheck`, `npm run build`, `npm test`, `npm run test:coverage` and `npm run test:e2e` locally. The last command accepts `NTFY_E2E_BINARY=/absolute/path/to/ntfy` (tested with 2.38.4) instead of Docker. Never test against public topics. Commit regenerated `build/` together with sources. Target the fork's `dev` branch. See [AGENTS.md](AGENTS.md) for security boundaries.
