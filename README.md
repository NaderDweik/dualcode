# DualCode

[![Open VSX](https://img.shields.io/open-vsx/v/naderdweik/dualcode?label=Open%20VSX)](https://open-vsx.org/extension/naderdweik/dualcode) [![Downloads](https://img.shields.io/open-vsx/dt/naderdweik/dualcode)](https://open-vsx.org/extension/naderdweik/dualcode)

DualCode runs Claude Code, Codex, Gemini CLI and any other coding CLI as one team inside **VS Code**, **Cursor**, **Windsurf** and **VSCodium**. Each CLI keeps its own subscription sign-in; DualCode never asks for API keys and never reads credential files.

<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/demo.gif" alt="DualCode planning, building in parallel, reviewing and reporting a task" width="360">

## What it does

- **Routes every step to the right model.** Four roles (lead, supervisor, worker, reviewer) each have an ordered list of profiles. A step goes to the best fit with the most room left in its plan, and the router says why in the log.
- **Balances your subscriptions.** Plan windows are read from each CLI: Claude's current session, weekly and per-model weekly limits, Codex's 5-hour and weekly limits. Workers move off the lead's account above 80%, parallel packages spread across accounts, and a full Opus-only window does not block Sonnet on the same plan.
- **Keeps work alive.** A checkpoint is saved before and after every step. On a limit, the step moves to the next account with a note to reconcile any partial edits. When every account is out, the task waits and resumes by itself at the earliest reset. Stop, crash or reload, then Resume continues from the last finished step.
- **Saves tokens.** Steps get a bounded handoff packet instead of a transcript. Chat stays on the model whose session is cached and rolls over to a fresh session with a compact handoff once the context grows past 60% of the window.
- **Applies one playbook to every model.** The built-in rules (quality bar, evidence, root causes, escalation, token discipline, autonomy and hard boundaries) go to Claude, Codex, Gemini or a custom CLI alike. Add your own in settings or in `.dualcode/RULES.md`.
- **Shows real numbers.** The Usage tab shows the same account-wide windows as your plan page, with reset times. Work done in this folder is shown separately.
- **Shows what changed.** The final report lists every file the task changed, with added, modified and deleted marks. Click a file to open its diff, or jump to Source Control.
- **Lets you approve the plan first.** Turn on `dualcode.approvePlan` and the task pauses after the lead's plan. Click **Build it**, or type what to change and the lead plans again.
- **Works from the editor.** Select code, right-click, **Ask DualCode About Selection**: the task box gets the file, the lines and the code. **Add to DualCode Task** in the Explorer (several files at once) attaches files as @ mentions.
- **Checks your setup.** DualCode checks that each `claude`, `codex` and `gemini` on your PATH is the official CLI. A look-alike is marked **Not compatible** and never gets work. Missing CLIs get an **Install** button and signed-out accounts a **Sign in** button.
- **Stays visible.** The status bar shows the current phase, a waiting task's resume time, or a blocker, and its tooltip shows plan usage. When a task ends while the panel is closed, you get a notification (`dualcode.notifyWhenDone`).
- **Undoes a task.** One click restores every file the last task changed, including files you had already edited before it started. Files you changed after the task are left alone.
- **Builds parallel packages in their own git worktrees.** Packages that run at the same time never share a working tree; each result is merged back before review. If two results collide, DualCode rebuilds that package in your folder. Turn it off with `dualcode.isolateParallel`.
- **Lets you watch every package.** Expand a package to see its files, its done-check, its live output while it runs, and its report and review afterwards.
- **Shows what a task cost.** The final report shows how much of each plan the task used (session and weekly windows) and the tokens it read and wrote.
- **Edits the team in the panel.** Drag models to reorder each role, switch models on and off, and add a second subscription with a small form. No JSON needed.
- **Keeps a history.** The History tab lists every finished task in this folder with its report, changed files and cost. **Run again** puts the task back in the box.
- **Starts you off.** One-click starters (fix failing tests, review my changes, write tests for this file, explain this project) and a Getting Started walkthrough.

### Spend less without losing quality

- **Spend dial: Max, Balanced, Eco.** Effort follows each package's difficulty and risk; easy packages try the lightest model first and move up only when review rejects them; reviewers read the diff, not whole files; tiny packages are merged. The plan shows an estimate before it runs, and the report shows how much less you spent per package than in your own Max tasks in this folder (measured, shown once there are three to compare with).
- **Fewer tokens per step.** A stable prompt prefix the CLIs can cache, a small repo map instead of exploring, the project's own tests run by DualCode with only the failures passed on, capped tool output, and MCP servers off for roles that don't need them.
- **Budgets and forecasts.** Cap a task at a share of each account and it stops there; the Usage tab forecasts when you will hit a limit and scores each model on cost and first-try passes.

### Stay in control

- **Steer a running task**: a note for the team or one package, or **Apply now** to restart that step with it.
- **Edit the plan** before it runs, and pin a package to a model and effort.
- **Review before it lands** (`dualcode.reviewBeforeApply`): accept or reject each hunk; the final pass waits for you.
- **Timeline**: a restore point after every step.
- **Command guard** (`dualcode.guard`): a risky command (push, `rm -rf` outside the folder, `sudo`, `curl | sh`, …) stops the task and asks you.
- **Best of 2**: build a package on two providers at once and keep the better result.
- **Overnight queue**: tasks run in order and wait for plan resets. **Background runs** (`dualcode.background`) keep going after the editor closes.

### Context, team and tools

- **@ mentions** for files, folders, symbols, the selection, git changes and problems. **Project memory** in `.dualcode/memory.md` (the lead proposes facts; you keep or dismiss them). **Recipes** in `.dualcode/recipes/`.
- **Team presets** (Fast and cheap, Best quality, Codex leads, Claude only, your own) and a shareable team file.
- **GitHub**: start from an issue (`#12`), review a pull request, commit the task's own files or open a draft PR from the report. **Fix with DualCode** on errors and failing tests. Local **MCP servers** per role (`dualcode.mcpServers`).
- **Local models**: Ollama and LM Studio can review, check and chat at no plan cost.
- **Delight**: a live team map, per-model edit colors in the gutter, task Replay, a self-contained HTML report export, and **DualCode: Ask…** for a quick read-only answer.

<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/screenshots/dark-review.png" alt="Review each hunk before it lands" width="340">
<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/screenshots/dark-kit-mention.png" alt="@ mentions in the task box" width="340">
<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/screenshots/dark-delight-map.png" alt="Live team map" width="340">
<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/screenshots/dark-queue.png" alt="Overnight queue" width="340">

<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/screenshots/dark-usage.png" alt="Plan usage" width="340">

<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/screenshots/dark-team.png" alt="Roles and playbook" width="340">
<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/screenshots/dark-report.png" alt="Final report with changed files" width="340">
<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/screenshots/dark-approve.png" alt="Plan waiting for approval" width="340">
<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/screenshots/dark-history.png" alt="Task history" width="340">

## Modes

- **Orchestrate**: the lead plans 1–8 packages, workers build them (in parallel when their files do not overlap), reviewers verify each one against its done-check, and the lead does a final pass. A failed review is retried at the same tier with the reviewer's notes, then one tier up, then by the lead; a fourth failure blocks with the evidence. Items that need you (spending, accounts, publishing, commits, deploys, deletes) are never done; they are listed under **Left for you**. `.dualcode/PROGRESS.md` mirrors the checkpoint so any person or model can continue.
- **Chat**: talk to one model. Its native session carries over between messages.

## Requirements

- VS Code 1.90 or newer, or an editor built on it (Cursor, Windsurf, VSCodium)
- At least one of: `claude` (Claude Code), `codex`, `gemini`, signed in through its own login flow. Use **Sign in** on an account card if needed.

## Install

DualCode is published on [Open VSX](https://open-vsx.org/extension/naderdweik/dualcode).

- **Cursor, Windsurf, VSCodium, Theia**: open Extensions, search **DualCode** (publisher Nader Dweik), Install. New releases can take a few hours to appear in Cursor and Windsurf. From a terminal: `cursor --install-extension naderdweik.dualcode` or `codium --install-extension naderdweik.dualcode`.
- **Visual Studio Code**: VS Code searches only Microsoft's marketplace, where DualCode is not listed yet. Download the `.vsix` from the [Open VSX page](https://open-vsx.org/extension/naderdweik/dualcode) (Download button), then run **Extensions: Install from VSIX…** from the Command Palette, or `code --install-extension naderdweik.dualcode-<version>.vsix`.

Reload the window and click the DualCode icon in the Activity Bar.

## Supported CLIs

| CLI | Install | Status |
| --- | --- | --- |
| Claude Code (`claude`) | `npm install -g @anthropic-ai/claude-code` | Verified |
| Codex (`codex`) | `npm install -g @openai/codex` | Verified |
| Gemini CLI (`gemini`) | `npm install -g @google/gemini-cli` | From docs |
| Cursor Agent (`cursor-agent`) | `curl https://cursor.com/install -fsS \| bash` | From docs |
| OpenCode (`opencode`) | `npm install -g opencode-ai` | From docs |
| Copilot CLI (`copilot`) | `npm install -g @github/copilot` | From docs |
| Qwen Code (`qwen`) | `npm install -g @qwen-code/qwen-code@latest` | From docs |
| Aider (`aider`) | `python -m pip install aider-install && aider-install` | From docs |
| Ollama (`ollama`) | [ollama.com](https://ollama.com) | From docs, never builds |
| LM Studio (local server) | [lmstudio.ai](https://lmstudio.ai), start its server; add a profile with `"cli": "lmstudio"` | From docs, never builds |

"From docs" means the adapter follows the CLI's documented headless mode but has not been run against a live install. Cursor, OpenCode, Copilot, Qwen and Aider appear as profiles only when their binary is found. Aider has no read-only mode, so it never takes plan or review steps.

## Profiles and roles

With no settings, DualCode uses Opus (lead), Sonnet (supervisor and reviewer), Haiku (worker), Codex (worker, reviewer, supervisor) and Gemini (worker, reviewer). Profiles whose CLI is not installed are skipped.

Each role's **+** menu offers one pool: your set-up models first, then every model of each connected CLI (Claude, Codex, …) you have not added yet; picking one adds it and creates its profile. A role chain can mix providers. Click a chip to set a reasoning effort for that model in that role (stored as `{ "profile": "codex", "effort": "high" }`), or to move or remove it.

**+ New role** adds your own role with a name, what it does, and a model. A *Builds* role can be assigned packages by the lead; a *Checks* role reviews every package after the reviewer (read-only) and can send it back. They live in `dualcode.customRoles`. The Playbook (`dualcode.playbook`, up to 12 rules) is editable in the same tab.

In the Team tab, **Add model** and **Change model…** offer a model picker and a reasoning-effort picker. Codex models are read live from `codex debug models` (cached for a day, with Codex's own default from its `config.toml` shown as the default); Claude lists Fable, Opus, Sonnet and Haiku. Other CLIs keep a free-text model box. The choice is saved as `model` and `effort` on the profile.

**More than one subscription.** Click **+** next to the account rings in the header (or **Add a subscription** at the bottom of the Usage tab), then pick Claude, Codex or **Other provider**: Gemini CLI, Cursor Agent, OpenCode, Copilot CLI, Qwen Code, Aider, Ollama, LM Studio, or a **Custom command** for any other coding CLI that reads the task on stdin. A CLI not in the team yet is added with its usual roles. For one already in it, Claude, Codex, Gemini and Copilot get a second account; the others keep one sign-in per computer. DualCode copies that CLI's models onto a new sign-in folder (`~/.claude-2`, `~/.claude-3` …), places each copy right after its original in every role, and opens a terminal to sign in with the other account. Work is then spread across both plans and moves to the other one when a plan is full. **Remove** on the account's Usage card takes it out again; the sign-in folder is kept.

```jsonc
"dualcode.profiles": [
  { "id": "opus",   "cli": "claude", "model": "opus",   "roles": ["lead"] },
  { "id": "sonnet", "cli": "claude", "model": "sonnet", "roles": ["supervisor", "reviewer"] },
  { "id": "haiku",  "cli": "claude", "model": "haiku",  "roles": ["worker"] },
  // A second Claude subscription: its own config folder, signed in once from the Usage tab.
  { "id": "opus-2", "cli": "claude", "model": "opus", "configDir": "~/.claude-second", "roles": ["lead"] },
  { "id": "codex",  "cli": "codex",  "roles": ["worker", "reviewer"] },
  // Any CLI that reads a prompt on stdin and prints an answer.
  { "id": "local",  "cli": "stdio", "command": "my-agent", "args": ["--quiet"], "roles": ["worker"] }
],
"dualcode.roles": { "lead": ["opus", "opus-2", "codex"] }
```

Claude Code runs headless, so it cannot ask before running a command. To let it run your build and tests during build steps, list them in `dualcode.claudeAllowedTools`, for example `["Bash(npm test:*)", "Bash(npm run build:*)"]`. Codex runs commands inside its workspace sandbox.

Other settings: `dualcode.customRoles`, `dualcode.playbook`, `dualcode.chatRole`, `dualcode.reserveLeadCapacityAbove`, `dualcode.strictRoles`, `dualcode.maxParallel`, `dualcode.autoResume`, `dualcode.rolloverTokens`, `dualcode.rules`, `dualcode.useProjectRules`, `dualcode.progressFile`, `dualcode.idleTimeoutMinutes`, `dualcode.usageRefreshMinutes`.

## Keyboard

- **Enter** sends, **Shift+Enter** adds a line
- **Ctrl/Cmd+L** focuses the task box, **Ctrl/Cmd+.** stops the task
- **Alt+1/2/3/4** switches between Session, Usage, Team and History
- **@** in the task box attaches files, symbols, your selection or changes
- **Drag files** from the Explorer or your file manager onto the task box to attach them (if the editor grabs the drop instead, hold **Shift** while dropping)
- **Ctrl/Cmd+Alt+D** opens **DualCode: Ask…** from anywhere

## Limits

- Plan usage is what each CLI reports. Gemini CLI reports none, so DualCode routes around Gemini using the errors it returns.
- A step that is stopped mid-edit can leave partial changes. The next model is told to inspect and reconcile them; review your Source Control panel too.
- DualCode never commits, pushes or deletes files on its own. It commits or opens a draft pull request only when you click **Commit** or **Draft PR** in a report.
- The command guard sees a command when the CLI reports it, which can be after it ran. Claude also gets a deny list for the clearest patterns; Codex runs in its sandbox.

## Development

Plain JavaScript and the VS Code API, no runtime dependencies.

```sh
npm test          # 26 offline tests: routing, limits, failover, resume, usage parsing, CLI streams, activation
npm run check     # syntax check
npm run package   # builds the VSIX with @vscode/vsce
```

`test/fake-cli.js` stands in for the CLIs, so tests need no accounts. `scripts/preview.js` renders the panel with mock data in headless Chromium.

Created by Nader Dweik. Licensed under MIT.
