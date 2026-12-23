# DualCode 1.3.0 — 87 product ideas (GOAT run, 2026-12-24, built, tests 390/390, not released)

Goal: all 100 ideas except 38 59 74 75 76 80 83 84 86 87 88 89 99 (they need money, accounts or human work). Local commits only; nothing pushed or published.

| Wave | What | State |
|---|---|---|
| W1 tokens | fast path, lean ask, budget, saved-you line, tokens by model, estimate, loop breaker, tidy reports | done |
| W2 git | /commit split, /pr, /review PR, dualcode ci, pre-push /hook, /resolve, /changelog | done |
| W3 trust | secrets + made-up imports, test proofs, regression watch, confidence, file reasons, cross-vendor, track record | done |
| W4 control | /approve some, /edit plan, /mine, /why, /pause, stopOn, dualcode watch, /tmux, token meter | done |
| W5 accounts | /queue + dualcode queue (waits for resets), sign-in preflight, pace warning, /usage forecast, outage fallback, .dualcode/settings.json | done |
| W6 terminal | OSC 8 links, /diff, Ctrl+K palette, --screen-reader, /tab | done |
| W7 speed | test impact, warm CLIs, dualcode bench | done |
| W8 growth | dualcode mcp, demo + --cast, dashboard, /card, /badge, /open, Neovim plugin | done |
| W9 platform | plugins, policy.json, lessons, monorepo, incremental repo map, localFirst, dualcode audit, npm run eval | done |

Decisions
- Skipped 11 (speculative execution) and 19 (streamed plan): both spend extra tokens, which works against the main goal of this release.
- Skipped 6 (shared reads): the repo map and project memory already give every step the same context; nothing concrete left to build.
- Project plugins run code, so they load only when `projectPlugins` is true in user settings (it is not a workspace-safe key).
- policy.json only tightens settings, so it is read from any folder.
- The outage fallback counts a status code only next to HTTP/status/code/error, so a stack trace with line 503 is not an outage.
- Test impact falls back to the full command when a config file changed or no related test is found. The regression watch reruns the full suite after a narrowed check.
- The eval suite was written but not run: it uses the user's plans.

Left for the user: push, release, Marketplace upload, live try of `dualcode ci`, `dualcode mcp` in a real client, and `npm run eval`.

---

# DualCode 1.2.0 — 9 features (GOAT run, 2026-12-23, built, tests 369/369, not released)

Goal: Aura, group chat, boss fight, pixel pet, The Office, /replay + .cast, /map, sound, /race. Then docs, tests, 1.2.0. No commit/push/publish.

| # | Package | Done-check | State |
|---|---------|------------|-------|
| 1 | Aura | record() returns aura/auraGained/auraRank; "+N aura" pop after a run; prompt border tinted by aura rank; tests | done |
| 2 | Group chat `/groupchat` `/gc` | last run's route/review events become a chat thread with per-provider voices; tests | done |
| 3 | Boss fight | test-fix runs show boss HP bar = packages; approvals hit, rejects strike back; loot at end; tests | done |
| 4 | Pixel engine + pixel pet | fx.pixels() half-block renderer; `/pet style pixel`; tests | done |
| 5 | The Office `/office` | inline pixel office, desks per agent, last-run handoffs fly desk to desk, ends itself; tests | done |
| 6 | `/replay` + `.cast` | runs saved to DUALCODE_HOME/replays; `/replay` plays at 10×; `/replay export` writes asciinema v2; tests | done |
| 7 | `/map` galaxy | git ls-files as star clusters by dir, last-run files glow; q exits; tests | done — includes untracked files, golden-spiral layout, `/map <folder>` zooms in |
| 8 | Sound (opt-in) | generated WAV, played detached; setting `sound` off by default; tests | done — WAV synthesized in code (no assets), afplay/powershell/paplay/pw-play/aplay, detached, throttled 1.2 s |
| 9 | `/race` | two models in separate git worktrees, side by side, pick winner, leaderboard; warns about tokens | done — reuses Best of two (`duel` passed through `run` to `engine.launch`); the reviewer or done-check picks the winner (a manual pick would stall the run); board in `cli.race`, `/race reset` |

Decisions
- Aura ranks: NPC 0, Main Character 1000, Aura Farmer 5000, Unbothered 15000, Infinite Aura 40000. Gains: task ok +100, fail −50, streak +50·streak (cap 500), badge +250, level up +500, jackpot +777.
- Everything new is pure functions of time/state so tests don't need a TTY; motion respects the motion level.
- No new runtime deps. Sound uses system players (paplay/aplay/afplay/PowerShell); silent if none.
- Group chat: starts at the last user message; each agent greets once in its own voice; review approvals and warnings become ✓/✗ reaction chips on the bubble they judge; bubbles widen on narrow terminals so short lines never wrap.
- Pixel pet: style defaults to ascii (works everywhere); pixel is opt-in via `/pet style pixel` or the picker, and falls back to ascii without colour.
- Office: plays inline like the other scenes (an alt-screen would fight the TUI composer); desks fade in, each handoff flies on an eased arc, ends on a green/amber glow at your desk (~7 s); one still frame without TTY/motion.
- Replay: every finished run (result or blocked) is saved to DUALCODE_HOME/replays as JSON, newest 30 kept; playback speeds up past 10× so a long run fits ~12 s, gaps clamped 60 ms–1.4 s; `.cast` keeps real timing with gaps capped at 2 s.

# DualCode 1.0.0 (2026-12-22, released)

- Add a subscription (+ in header, Usage card), Other provider (any CLI or custom command), Remove on extra accounts.
- Antigravity CLI (`agy`) adapter, checked against live agy 1.4.2; replaces Gemini in the default team. Gemini CLI's "no longer supported for individuals" answer is recognized and points to Antigravity.
- Live end-to-end runs (failing test → fixed, tests pass): Claude 28 s, Codex 36 s, Antigravity 41 s, mixed (Claude lead, agy worker, Codex reviewer) 42 s. Gemini CLI refused by Google for personal accounts (expected). Cursor Agent, OpenCode, Copilot, Qwen, Aider, Ollama, LM Studio not installed here: not run live.
- agy 1.6.2: final pass returned an empty SUCCESS after a declined command. Fixed with a --settings allow rule for read-only checks/tests (live-tested: allowed chained npm test && git status; redirect stayed blocked) and empty-SUCCESS = error. Re-run: done in 35 s.
- New README, docs/showcase images, docs/accounts.gif (scripts/showcase.js), re-recorded demo GIF.
- Left for the user: publish to Open VSX (needs their token), upload VSIX to the VS Code Marketplace.

# DualCode 0.8 — all 48 PM features (GOAT run, started 2026-12-22)

Goal: build every feature from the PM list (Eco #1-20, control #21-25, plans #26-31, context #32-35, integrations #36-41, delight #42-46, safety #47-48) with Claude (Opus lead, Sonnet builders/supervisors, Haiku workers) and Codex (gpt-6.3-astra high via `codex exec` in its own worktree) as builders. Never push/publish.

## Decisions
- Feature bus first (5885c74): engine hooks route/prompt/result/taskEnd/view (src/hooks.js), src/features/*.js and media/features/*.{js,css} auto-loaded, panel hook points (top, composer, empty, usage, team, package, taskActions, plan, report, message, action:*). Lets 5 builders work in parallel with few conflicts.
- Shared rules for builders: scratchpad briefs/COMMON.md. Builders never edit version/CHANGELOG/README; the lead does.
- Codex workers cannot commit inside their sandbox; the lead reviews and commits their worktrees.
- Supervision: one Sonnet cross-package review per wave (not per package) plus the lead's own diff/screenshot review — same safety, far fewer tokens.
- Not building LLMLingua-style prompt compression (research: hurts coding-agent accuracy).
- Budget at start: Claude session 36% / weekly 9%; Codex session 13% / weekly 19%.

## UI redesign "Conductor" (2026-12-22, done)
- Spec: scratchpad/briefs/ui-redesign.md. Ensemble seats replace usage bars; calm empty stage with animated pipeline; one-row console with a Run settings popover; folding Team sections; purposeful motion.
- Builder: Sonnet on main; Opus reviews screenshots at 300 px and 900 px, dark and light.

## Status: 0.8.0 done (2026-12-22)
- All 48 features merged; 297 tests pass; VSIX built and installed in Cursor. Not pushed, not published.
- Cross-package review: 12 findings, all fixed (test/seams.test.js).
- Real runs: Claude-only bug fix with Eco + checks, 34 s, DualCode ran `npm test` itself. Codex was out of session (resets 04:17), so no mixed real run this time.
- Open: guard allow-list is per rule (allowing one push allows all); background runs show an empty task card until import; Ollama/LM Studio, gh flows, vscode.diff, edit colors and Ask… untested against real installs.

## Notes so far
- Wave 1 merged (200 tests). Verified with free local commands that Codex accepts `tool_output_token_limit` and `mcp_servers={}` (it rejects a wrong value type for them).
- Decision: Eco savings in reports are measured against this folder's own Max tasks (≥ 3), never assumed factors.
- Final pass todo: fold Spend dial + Budget + Team chips into one compact composer row; plan editor density; check the real run with Eco on.

## Packages
| Wave | Pkg | Features | Builder | Status |
|---|---|---|---|---|
| 0 | bus | plugin layer | Opus | done |
| 1 | W1 eco-core | 1 2 3 13 14 15 20 | Sonnet | merged |
| 1 | W2 eco-io | 6 7 8 10 11 12 | Codex | merged |
| 1 | W3 tokens | 17 18 19 28 29 | Sonnet | merged |
| 1 | W4 control | 21 22 25 | Sonnet | merged |
| 1 | W5 context | 4 5 9 16 | Codex | merged |
| 2 | W6 diffs | 23 24 | Sonnet | merged |
| 2 | W7 memory | 30 32 33 34 35 | Sonnet | merged |
| 2 | W8 integrations | 36 37 38 39 40 41 | Codex | merged |
| 2 | W9 delight | 42 43 44 45 46 | Sonnet | merged |
| 3 | W10 plans | 26 27 31 | Codex | merged |
| 3 | W11 safety | 47 48 | Codex | merged |
| 3 | final | version 0.8.0, changelog, README, review, real run, taste pass | Opus | merged |

# DualCode 0.6 — progress

Goal: build all ten enhancements as 0.6.0: real smoke run, undo a task, parallel packages in git worktrees, live per-package output, cost per task, in-panel team editor, more CLI adapters, task history, quick actions, Getting Started walkthrough, demo GIF.

Base: `~/dualcode-next` `main` at bc5d587 (0.5.0, pushed, live on Open VSX). Each package on its own branch in `~/dualcode-wt-<id>`, merged by the lead.

## Decisions
- Real smoke run (0) uses the user's plans: the user asked for it explicitly; kept to the smallest models, read-only, one-line prompts.
- Worktree isolation only when 2+ work steps run at once in a git repo; base commit built with a temporary index (user's index and tree untouched); worktrees live in `.git/dualcode-worktrees/`; heavy ignored folders (node_modules, .venv, venv, vendor) are symlinked; a patch that does not apply falls back to a serial rerun in the main tree.
- Undo stores baseline contents as git blobs (`git hash-object -w`), so it can restore files that were dirty before the task; files changed again after the task are left alone and listed.
- New CLIs are optional defaults: skipped when not installed, marked experimental until verified with a real install.
- No commits pushed and nothing published without the user.

## Packages
| # | Package | Owner | Done-check | Status |
|---|---|---|---|---|
| W1-K | Real smoke run of claude + codex through runCli/probeAccount | Opus | ok:true, usage, session id, resume works | done |
| W1-A | Undo a task | Sonnet | temp-repo tests: restore dirty/clean/added/deleted, skip re-edited | done |
| W1-B | Parallel packages in git worktrees | Sonnet, lead design | temp-repo engine test: two parallel packages, both patches land, main index untouched, conflict → serial | done |
| W1-C | Live per-package output + expandable package rows | Sonnet | engine emits stream events in workflow mode; screenshot | done |
| W1-E | In-panel team editor | Sonnet | reorder/toggle/add/remove write settings; screenshot | done |
| W1-F | Adapters: Cursor Agent, OpenCode, Copilot CLI, Qwen Code, Aider | Sonnet (research) | fake-stream tests per adapter; flags cited from docs | done |
| W1-H | Quick actions + Getting Started walkthrough | Haiku → Sonnet check | walkthrough contributes valid; screenshot | done |
| W2-D/G | Cost per task + task history tab | Sonnet | engine tests; screenshot | done |
| W3-J | Demo GIF | Haiku + lead | GIF < 3 MB, smooth, readable | done |
| W3 | Version 0.6.0, README, CHANGELOG, final pass | Opus | tests, vsce ls, screenshots | done |

## Wave 1 results
- Real smoke run (claude haiku + codex, read-only one-liners, then a full orchestrated task in a temp repo: plan → build (Codex) → review → final, 38 s): all OK, resume works, usage probes work.
- Found and fixed with the real run: Codex headless runs waited for a human approver (`-c approval_policy="never"`); Codex cache-write tokens; DualCode's own PROGRESS.md was listed as a changed file and would have been undone.
- Merge fixes: live-output flush used the worktree path instead of the main folder.
- Adapters for Cursor, OpenCode, Copilot, Qwen, Aider are from docs, not verified with real installs.

## Wave 2 results
- Cost per task + History tab merged (83 tests). Polish merged: ellipsis on collapsed packages, live box top fade, quick actions aligned with Setup (hover bleeds 8px), compact "+" and a chevron between role choices so chains fit on one line.
- Real run of two parallel packages with worktree isolation (Codex workers, Haiku lead/reviewer): both built in their own worktrees concurrently, merged, verified, no leftovers (39 s).
- Demo GIF merged: docs/demo.gif, 360x720, 12 fps, 2.2 MB, real panel driven by scripts/demo.js (`npm run demo`).
- Independent review of the whole 0.6 diff: 10 findings, all fixed with failing-first tests (94 tests). Worst: removing a model on default settings wrote every uninstalled optional CLI into settings.
- Final real run (Haiku lead/reviewer, Codex worker) found a bug the tests missed: the extension called snapshotTree(cwd, {extra}) but it took positional args, so Changed files and Undo were empty. Fixed (accepts both) and rerun: 2 files listed, history record done, real undo restored README.md with the user's own uncommitted line kept and removed hello.txt.
- Packaged dualcode-0.6.0.vsix (482 KB, no tests/scripts/docs inside); copy in ~/Downloads.

## Left for the user
- Push 0.6.0, publish to Open VSX and the Microsoft marketplace.

---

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
