Use the project [AGENTS.md](../AGENTS.md) for current approvals and testing guidance.

- Every `/api/*` route checks the Host header against the allowlist in `collector/results/api.js`. A new client on another host goes in `config.lanePlanner.allowedHosts`; never remove the check.
- Anything that leaves the Mac goes through `collector/lib/public-snapshot.js` (quota fields only). Never host or upload `/api/sessions`, `/api/results`, `data/usage.db` or the Lane Planner.
- `.github/workflows/checks.yml` defaults to manual dispatch. Anthony can approve other triggers.
