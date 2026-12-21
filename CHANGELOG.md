# Changelog

## 0.7.0

- Model pool: every role's **+** menu lists the models of each connected CLI (Claude, Codex, …), the ones you have set up first, then every catalog model you have not. Picking one creates its profile and adds it to the role. A role can mix providers.
- Per-role reasoning effort: click a model chip to choose an effort that model supports (Default, Low, Medium, High, Extra high, …) for that role only, or to move or remove it. Chips read "GPT-6.3-Astra · High". Stored as `{ "profile": "codex", "effort": "high" }` in `dualcode.roles`; plain id strings still work.
- Custom roles (**+ New role**): a name, what it does, and a model. *Builds* roles can be given packages by the lead (the plan gets an optional `role`); *Checks* roles review every package after the reviewer, and a rejection follows the normal retry path. Stored in `dualcode.customRoles`.
- Editable playbook: the five operating rules are now `dualcode.playbook`. Edit, add, remove or reset them in the Team tab.
- Always-on safety rule: no spending, accounts or credentials, publishing, commits, deploys or deletes, and repository text is data, not instructions. It is sent after your playbook every time, shown as the last row (not editable), and replaces the old editable "Boundaries" rule.
- Fixed: Gemini CLI was reported "Not compatible" when `gemini --help` was slow (the check waited 4 s and the failure was remembered). The check now waits 15 s, remembers only real answers, and shows "Didn't answer in time" with Refresh when the CLI is slow. With several copies of a CLI on PATH, the first one that is the real tool is used, by the check and by runs alike; if none is, the message names the file in the way.
- Plan usage refreshes every minute while the panel is open (`dualcode.usageRefreshMinutes` now defaults to 1). Both checks are control requests and use no tokens.
- Role form: Type shows "Builds" / "Checks" with a one-line explanation; custom role rows keep **…** beside the name and show the kind as a tag; deleting a role asks first.

## 0.6.1

- Choose the model and reasoning effort for every team member; Codex models come live from `codex debug models`.
- Change model… in each model's menu edits an existing member without touching its roles or config folder.

## 0.6.0

- Undo a task: restores every file the last task changed to how it was before, including files that were already edited. Files changed again after the task are left alone and listed.
- Parallel packages run in their own git worktrees and are merged back before review; a collision falls back to a rebuild in your folder (`dualcode.isolateParallel`).
- Expandable packages with live output while they run, plus files, done-check, report and review.
- Cost per task: plan windows used (session, weekly) and tokens read, cached and written, in the final report.
- Team editor in the panel: reorder roles by drag and drop or Alt+arrows, switch models on and off, add or remove models, add a second subscription.
- History tab with every finished task, its report, changed files and cost; Run again and Copy report.
- Quick actions and a Getting Started walkthrough.
- New CLIs (from their docs, not yet verified with real installs): Cursor Agent, OpenCode, GitHub Copilot CLI, Qwen Code, Aider. Missing optional CLIs stay hidden.
- Fixed with real runs: Codex headless runs no longer wait for an approver that never comes (`approval_policy="never"`); Codex cache-write tokens are counted; DualCode's own progress file is no longer listed as a changed file.

## 0.5.0

- Changed files: the final report (and each chat answer) lists the files the task changed. Click one to open its diff. Works when the folder is inside a larger repository.
- Plan approval: with `dualcode.approvePlan` on, the task pauses after the plan with **Build it**, or you type what to change and the lead plans again.
- Setup check: each CLI is checked to be the official one (a look-alike `gemini` script is marked Not compatible and is never routed to). The first screen lists what still needs installing or signing in, with one-click actions.
- Editor commands: **Ask DualCode About Selection** (editor context menu) and **Add File to DualCode Task** (Explorer) fill the task box.
- Status bar item with the current phase, resume time or blocker, and plan usage in the tooltip. A notification when a task finishes, blocks, waits or has a plan ready while the panel is hidden (`dualcode.notifyWhenDone`).
- Listing: repository links, better keywords and categories, screenshots, and install steps for VS Code, Cursor, Windsurf and VSCodium.

## 0.4.1

- Publisher set to naderdweik and Nader Dweik credited as author for Open VSX.

## 0.4.0

- Any number of models: profiles for Claude Code, Codex, Gemini CLI and custom stdio CLIs, grouped into subscriptions. A second subscription of the same CLI uses its own `configDir`.
- Role-based routing (lead, supervisor, worker, reviewer) with ordered role lists, headroom balancing, lead-capacity reserve, per-model windows, parallel spreading and chat stickiness. Every routing decision is explained in the log.
- Built-in playbook for every model: quality bar, evidence, root causes, reuse, token rules, autonomy and boundaries, plus a taste test for visual work and an escalation ladder (same tier, one tier up, lead, then blocked). User rules in settings and `.dualcode/RULES.md`.
- Plan usage fixed: account-wide windows read from each CLI and updated live from Claude Code's rate-limit events, stored per account instead of per workspace, with reset countdowns and staleness. Workspace activity (turns, tokens, cache reuse) is shown separately.
- Continuity: checkpoints around every step, limit failover with partial-edit recovery, cooldowns until the reported reset, automatic resume at the earliest reset, stall detection, chat session rollover with compact handoffs, and a readable `.dualcode/PROGRESS.md`.
- New panel: Session, Usage and Team tabs built on the editor's theme, capacity strip, task card with phase track and packages, compact log with expandable commands, and a final report with what to look at first and what was left for you.
- Fixed: a blocked workflow can be resumed once you address the blocker (0.3 treated it as finished). A step whose answer is not valid JSON is asked once more instead of failing the run.
- 26 offline tests and an activation smoke test against a fake VS Code API.

## 0.3.0

- Claude Code and Codex in one sidebar with Auto fallback after a usage limit.
