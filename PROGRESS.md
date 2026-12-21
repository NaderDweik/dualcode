# DualCode 0.4 — progress

Goal: one editor view that runs any number of coding CLIs as a team, balances subscriptions by real plan usage, never loses work to limits or resets, and applies one set of operating rules to every model.

## Done (verified)

| Package | Check |
|---|---|
| Profiles, accounts, role chains (`src/profiles.js`) | `test/core.test.js` |
| CLI adapters for Claude, Codex, Gemini, stdio (`src/adapters.js`, `src/runner.js`) | `test/runner.test.js` spawns `test/fake-cli.js` |
| Account usage: get_usage, Codex app-server, live stream windows (`src/usage.js`) | fixtures in `test/fixtures/` |
| Router with headroom, reserve, per-model windows, spread, stickiness (`src/router.js`) | `test/core.test.js` |
| Playbook and workflow state machine with escalation (`src/playbook.js`, `src/workflow.js`) | `test/core.test.js` |
| Continuity: packets, rollover, PROGRESS.md, git snapshot (`src/continuity.js`) | `test/core.test.js` |
| Engine: failover, cooldowns, auto-resume, stop/resume, chat sessions (`src/engine.js`) | `test/engine.test.js` |
| Panel (`media/`) | `scripts/preview.js` screenshots, dark and light |
| Activation and webview protocol (`extension.js`) | `test/extension.test.js` |
| VSIX | `npm run package`, contents listed |

## Decisions

- Usage numbers come only from the CLIs (Claude `get_usage` control request, Codex `account/rateLimits/read`, Claude `rate_limit_event`). No credential files are read and no undocumented web endpoints are called.
- Claude's stream reports utilization as a fraction; `get_usage` reports a percentage. Both are normalised to percent.
- Gemini resumes sessions by list index, so it always starts fresh with the handoff packet.
- Chat defaults to the supervisor role to save lead capacity; `dualcode.chatRole` changes it.
- A limit no longer requires a clean Git tree to fail over: the next model gets the changed-file list and a reconcile instruction instead.

## Not verified without real accounts

- The exact field names of Claude Code's `get_usage` response on the user's CLI version (parser accepts `utilization`, `utilization_precise`, `used_percentage`; percent).
- Limit messages from each CLI in real outages (patterns cover the known wordings and reset formats).
- Sign-in into a second subscription via `configDir` (relies on `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`).
- Behaviour inside a real Cursor/VSCodium window (tested against a fake API).

## Next

- Watch the first real runs: compare the Usage tab against claude.ai's usage page and Codex's `/status`.
- Optional: per-role effort defaults, a cost view per package.
