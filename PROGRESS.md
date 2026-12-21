# DualCode 0.5 — progress

Goal: make DualCode clearly better than 0.4.1 where users feel it first, and make it findable for people who search for it.

Working copy: `~/dualcode-next` (clone of github.com/NaderDweik/dualcode, `main` = 0.4.1). Each package is built on its own branch in a git worktree `~/dualcode-wt-<id>` and merged here by the lead.

## Why a friend could not find it (diagnosis, 2026-12-21)

- `naderdweik.dualcode` 0.4.1 **is live on Open VSX** (published 12:26 UTC) and is the first result for "dualcode".
- It is **not** on the Visual Studio Marketplace. Microsoft VS Code only searches that marketplace, so VS Code users never see it.
- Cursor and Windsurf mirror Open VSX with a delay; a release that is hours old can be missing there.
- Searching "claude", "codex" or "dual" ranks it below 40+ older extensions (0 downloads, no repository link, unverified namespace).

## Decisions

- Version 0.5.0. No new runtime dependencies; plain JS like the rest of the code.
- Work happens in a separate clone; the user's `~/dualcode` (with uncommitted 0.3 edits) is not touched.
- Nothing is pushed or published without the user. Branches stay local.
- No real model calls during testing (they would use the user's plans); the fake CLI covers runs.

## Packages (ranked by what a user notices first)

| # | Package | Owner | Done-check | Status |
|---|---|---|---|---|
| P0 | Listing and README: repository/homepage/bugs, keywords, categories, gallery banner, screenshots with absolute URLs, install steps for VS Code, Cursor, Windsurf, VSCodium | Haiku → Sonnet check | vsce ls passes, package.json valid, README images use GitHub raw URLs | done |
| P1 | Setup check: verify each CLI is the real one (`--version` signature), mark wrong binaries "Not compatible" and skip them in routing; first-run card with Install / Sign in per CLI | Sonnet → Sonnet check | new tests pass; a fake `gemini` with other output is reported not compatible | done |
| P2 | Review changes: snapshot changed files at task start, list files the task changed in the final report, click opens the diff, "Open Source Control" button | Sonnet → Sonnet check | tests pass; preview screenshot shows the list | done |
| P3 | Status bar item (running phase or lowest plan headroom) and a notification when a task finishes or blocks while the panel is hidden | Haiku → Sonnet check | smoke test passes with fake API; text correct for idle/running/waiting | done |
| P4 | Editor context: "Ask DualCode about selection" in editor context menu and palette; prefills the task box with file:line reference and snippet | Haiku → Sonnet check | smoke test registers commands; message posts to webview | done |
| P5 | Plan approval: optional `dualcode.approvePlan`; after the plan the task waits with Build / Revise buttons | Sonnet → lead check | engine test covers approve and revise | done |

## Result (2026-12-21)

- All six packages built, checked by a supervisor, fixed where it found problems, merged into `main` of `~/dualcode-next` (local only), version 0.5.0.
- 42 offline tests pass (26 before), `npm run check` clean, `vsce ls` lists only runtime files, `dualcode-0.5.0.vsix` built.
- Supervisor findings fixed: prefill lost on first panel open (P4), unescaped tooltip labels and 0% for missing data (P3), duplicate status strip and mixed wording (P1), wrong paths when the folder is inside a larger repo (P2), double click on Build it (P5).
- Lead fixes at integration: plan-ready state in the status bar and notifications, spacing above Setup, consistent "Install official" label, no personal paths in public screenshots.
- Not verified in a real editor window or with real model runs (fake CLI and fake VS Code API only).

## Risks

- Parallel branches touch `extension.js` and `media/panel.js`; merge in order P0, P1, P3, P4, P2, P5 and rerun tests after each.
- Version probes must not hang: 4 s timeout, cached per binary path.
- `git.openChange` needs the built-in Git extension; fall back to opening the file.

## Left for the user

- Publish 0.5.0 to Open VSX and to the Visual Studio Marketplace (needs an Azure DevOps publisher `naderdweik` and a PAT).
- Claim the Open VSX namespace (verified badge).
- Commit/push the merged result.

---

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
