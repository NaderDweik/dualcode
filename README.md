<p align="center">
  <img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/terminal.png" alt="DualCode in a terminal: Claude Code, Codex and Antigravity as one team, and /race putting two models on the same task" width="100%">
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=naderdweik.dualcode"><img src="https://img.shields.io/badge/VS%20Code-Marketplace-1b1d21?labelColor=4c9aff" alt="VS Code Marketplace"></a>
  <a href="https://open-vsx.org/extension/naderdweik/dualcode"><img src="https://img.shields.io/open-vsx/v/naderdweik/dualcode?label=Open%20VSX&labelColor=4c9aff&color=1b1d21" alt="Open VSX"></a>
  <a href="https://open-vsx.org/extension/naderdweik/dualcode"><img src="https://img.shields.io/open-vsx/dt/naderdweik/dualcode?label=downloads&labelColor=4c9aff&color=1b1d21" alt="Downloads"></a>
  <img src="https://img.shields.io/badge/license-MIT-1b1d21?labelColor=4c9aff" alt="MIT license">
</p>

# DualCode

**You already pay for Claude Code, Codex or Antigravity. DualCode makes them work together, right in your terminal.**

```sh
curl -fsSL https://naderdweik.com/dualcode/install.sh | bash     # macOS and Linux
irm https://naderdweik.com/dualcode/install.ps1 | iex             # Windows PowerShell
```

Then `cd` into a project and type `dualcode`. One binary, nothing else to install.

Type what you want built. A lead model writes a plan and splits it into small packages. Cheaper models build those packages in parallel, a different model reviews each one against its own check, and the lead does a final pass. You get one report with every changed file, what it cost, and what is left for you.

It runs in **any terminal** and inside **VS Code**, **Cursor**, **Windsurf** and **VSCodium**. Each CLI keeps its own sign-in. DualCode never asks for API keys and never reads credential files.

## In your terminal

The full team in one command, with no editor open. It looks and feels like Claude Code, with the whole team behind it.

```sh
cd your-project
dualcode                                    # open a session: ask, give tasks, / for commands
dualcode "fix the failing tests"            # or run one task: plan, build in parallel, review, final pass
dualcode --chat "why is login slow?"        # one quick answer
git diff | dualcode "review this change"    # the task can come on stdin
dualcode status                             # your CLIs, accounts and usage
dualcode resume                             # continue after a stop or a full plan
dualcode update                             # newest version, checksum verified
```

In a session, the same keys as Claude Code work:

| | |
|---|---|
| `/connect` | add Claude Code, Codex, Antigravity, Gemini, Qwen Code, Copilot, Cursor, OpenCode, Aider or Ollama: installs it if needed, signs in with the CLI's own login, picks its model. A second account of the same CLI runs side by side |
| `/mcp` | MCP servers for the builders: checked live, added from a list of well-known servers or any command, per role |
| `/vibe` | the animated scene above the input box: the sky by the hour or today's holiday (Christmas, Eid, Ramadan, Diwali, Lunar New Year, Día de Muertos, Hanukkah and more) |
| `/stats` · `/wrapped` · `/share` | your level, streak and badges; your year as a story; a card to post |
| `/pet` · `/feed` · `/birthday` | your pet beside the input box (10 kinds, 10 colours, your name for it), and a cake on your birthday |
| `/office` · `/groupchat` · `/boss` | the last run as a pixel office, a team group chat, or a boss fight |
| `/replay` · `/replay export` | the last run at 10×; save it as an asciinema `.cast` |
| `/map` · `/race` · `/sound` | your codebase as a galaxy; two models race the same task; sound cues (off by default) |
| `/permissions` | what Claude Code builders may run without asking; when a builder is refused a command, DualCode asks and continues once you allow it. **Full access** turns off every permission check for all CLIs, like `--dangerously-skip-permissions` |
| `/model` | pick the chat model from every connected provider's live list (arrows or mouse, ←→ for effort) |
| `/` | command menu: `/usage`, `/agents`, `/config`, `/doctor`, `/login`, `/memory`, `/review`, `/init`, `/undo`, `/export` and more. Each opens a menu you drive with ↑↓ and Enter or the mouse (`/help` lists them all) |
| `@` | mention a file, with completion |
| `!` | run a shell command in the project |
| `#` | save a rule to `.dualcode/RULES.md`; every agent reads it |
| Shift+Tab | switch mode: auto, team, plan (approve before building), chat |
| typing during a run | a note the team reads at its next step; commands wait until the run ends |
| ↑↓ / click during a run | pick an agent; ⏎ or a second click shows what it is doing |
| Esc | close the agent view, then interrupt a running task (`/resume` picks a conversation to continue) |
| `\` Enter, Alt+Enter | new line; pastes stay one message |

Small talk like "hi" is answered by the cheapest Claude model with no tools loaded (about 1k tokens). Questions get one model's answer; tasks go to the team.

It reads the team from your editor's DualCode settings (VS Code, Cursor, Windsurf, VSCodium) and from `~/.dualcode/settings.json`, so a team set up in the editor works unchanged. Ctrl-C stops after the current step is saved; `dualcode resume` picks it up. When every plan is full, it waits for the reset and continues by itself.

A project's own `.vscode/settings.json` can tune a run (eco level, rules, parallelism) but cannot change which commands DualCode starts: profiles, MCP servers and allowed tools come from your user settings only.

<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/showcase/terminal-office.png" alt="/office: every model at its desk, passing the work along as it happens" width="100%">

<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/showcase/terminal-map.png" alt="/map: your codebase as a galaxy, with the files the last run touched lit up" width="100%">

## Why a team, not one model

- **Better results.** The model that writes the code is never the one that checks it. A review that fails goes back with notes, then up one tier, then to the lead.
- **Less spend.** Easy packages go to the lightest model that can do them. Reviewers read the diff, not the whole repo. Steps get a short handoff, not a transcript.
- **No dead ends.** DualCode reads the same usage your plan page shows. When one plan is full, the step moves to another account. When every plan is full, the task waits and resumes by itself at the reset.

## In your editor

The same team, as a panel in VS Code, Cursor, Windsurf and VSCodium.

<p align="center"><img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/showcase/hero.png" alt="DualCode in the editor: every coding agent you pay for, working as one team" width="100%"></p>

<p align="center"><img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/demo.gif" alt="DualCode planning, building in parallel, reviewing and reporting a task" width="380"></p>

<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/showcase/review.png" alt="Review every hunk before it lands, and steer a running task" width="100%">

<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/showcase/team.png" alt="Pick any model and reasoning level for each role" width="100%">

<img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/showcase/plans.png" alt="Every subscription in one view; add accounts and providers in one click" width="100%">

### Get started in the editor

1. **Install DualCode.** Search **DualCode** in the Extensions view (publisher Nader Dweik). It is on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=naderdweik.dualcode) and on [Open VSX](https://open-vsx.org/extension/naderdweik/dualcode) for Cursor, Windsurf and VSCodium.
2. **Have at least one coding CLI signed in**: Claude Code, Codex or Antigravity CLI. The Usage tab shows what it found, with **Install** and **Sign in** buttons for anything missing.
3. **Click the DualCode icon** in the Activity Bar, describe the outcome you want, and press Enter.

That's it. The default team is Opus (lead), Sonnet (supervisor and reviewer), Haiku (worker), Codex and Antigravity. Change any of it on the Team tab.

## What you get

### A team that checks its own work
- **Orchestrate** mode: the lead plans 1–8 packages, workers build them (in parallel, each in its own git worktree), reviewers verify each one, and the lead signs off. **Chat** mode talks to one model.
- **Your project's own tests run between steps**, so reviewers see real failures, not guesses.
- **Best of 2**: build a hard package on two providers at once and keep the better one.
- **Live team map**, per-model colors in the editor gutter, task **Replay**, and an HTML report you can share.

### You stay in control
- **Approve the plan** before anything is built, or edit it and pin a package to a model.
- **Steer** a running package with one note, or restart it with **Apply now**.
- **Review before it lands**: accept or reject each hunk.
- **A restore point after every step**, and one-click **Undo task**.
- **Command guard**: a risky command (push, `rm -rf` outside the folder, `sudo`, `curl | sh`) stops the task and asks you.
- Things that need you (spending, accounts, publishing, commits, deploys, deletes) are never done for you. They are listed under **Left for you**.

### Spend less without losing quality
- **Spend dial: Max, Balanced, Eco.** Effort follows each package's difficulty and risk. The plan shows an estimate before it runs; the report shows what it really used.
- **Budgets**: cap a task at a share of each plan and it stops there.
- A stable prompt prefix the CLIs can cache, a small repo map instead of exploring, capped tool output, and tool servers only for the roles that need them.

### All your subscriptions, one view
- **Plan usage** for every account, the same windows and reset times as your plan page, plus a forecast of when you will hit a limit.
- **Add a subscription** with the **+** next to the account rings: a second Claude or Codex account signs in to its own folder, and work spreads across both.
- **Other provider** adds any coding CLI below, or a **custom command** for anything that reads a task on stdin.
- **Overnight queue** and **background runs** that wait for plan resets and keep going.

<p align="center"><img src="https://raw.githubusercontent.com/NaderDweik/dualcode/main/docs/accounts.gif" alt="Adding a second Claude subscription and the Antigravity CLI from the panel" width="380"></p>

### Fits how you work
- **@ mentions** for files, folders, symbols, your selection, git changes and problems. **Drag files** onto the task box.
- **Project memory** (`.dualcode/memory.md`), **recipes** (`.dualcode/recipes/`) and **team presets** you can share.
- **GitHub**: start from an issue (`#12`), review a pull request, commit the task's files or open a draft PR from the report.
- **Right-click → Ask DualCode About Selection**, **Fix with DualCode** on errors and failing tests, and **DualCode: Ask…** (Ctrl/Cmd+Alt+D) for a quick read-only answer.
- **History** of every task in this folder with its report, files and cost.

## Supported CLIs

| CLI | Install | Status |
| --- | --- | --- |
| Claude Code (`claude`) | `npm install -g @anthropic-ai/claude-code` | Tested end to end |
| Codex (`codex`) | `npm install -g @openai/codex` | Tested end to end |
| Antigravity CLI (`agy`) | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | Tested end to end |
| Gemini CLI (`gemini`) | `npm install -g @google/gemini-cli` | Enterprise and paid API keys only* |
| Cursor Agent (`cursor-agent`) | `curl https://cursor.com/install -fsS \| bash` | From docs |
| OpenCode (`opencode`) | `npm install -g opencode-ai` | From docs |
| Copilot CLI (`copilot`) | `npm install -g @github/copilot` | From docs |
| Qwen Code (`qwen`) | `npm install -g @qwen-code/qwen-code@latest` | From docs |
| Aider (`aider`) | `python -m pip install aider-install && aider-install` | From docs |
| Ollama (`ollama`) | [ollama.com](https://ollama.com) | From docs · reviews only |
| LM Studio (local server) | [lmstudio.ai](https://lmstudio.ai) | From docs · reviews only |

**Tested end to end** means a real task went through plan, build, review and final pass with that CLI, on a real account (see below). **From docs** means the adapter follows the CLI's documented headless mode but has not been run against a live install yet.

\* Google stopped serving Gemini CLI for personal Google accounts on 18 June 2026; [Antigravity CLI](https://antigravity.google/docs/cli) replaces it. If Gemini CLI refuses your account, DualCode says so and points you to Antigravity.

Ollama and LM Studio answer in text only, so they review, check and chat at no plan cost but never build. Aider has no read-only mode, so it never plans or reviews.

## Tested on real accounts

1.0.0 was checked with real subscriptions, not only mocks. Each team got the same job: a small project whose test fails because of an off-by-one bug, and the prompt *"Fix the bug so `npm test` passes."* DualCode planned, built, reviewed and signed off on its own.

| Team | CLI version | Result | Time |
| --- | --- | --- | --- |
| Claude Code only (Haiku in every role) | Claude Code 2.1.355 | Fixed, `npm test` passes | 28 s |
| Codex only | codex-cli 0.179.0 | Fixed, `npm test` passes | 36 s |
| Antigravity only (Gemini Helium, low effort) | agy 1.4.2 and 1.6.2 | Fixed, `npm test` passes | 35–41 s |
| **Mixed: Claude leads, Antigravity builds, Codex reviews** | all of the above | Fixed, `npm test` passes | 42 s |
| Gemini CLI on a personal Google account | gemini 0.74.1 | Refused by Google; DualCode explains it and moves on | 5 s |

Also checked live: the Antigravity event stream and model list (`agy models`), a server-side 503 from Antigravity (reported, not retried forever), and Claude and Codex plan usage read live from each CLI during the runs. Behind that, 313 offline tests cover routing, limits, failover, resume, usage parsing, every CLI's stream format and the panel.

## Install details

- **VS Code**: Extensions → search **DualCode** → Install. Or `code --install-extension naderdweik.dualcode`.
- **Cursor, Windsurf, VSCodium, Theia**: Extensions → search **DualCode** → Install (from Open VSX; new releases can take a few hours to appear). Or `cursor --install-extension naderdweik.dualcode`.
- **From a file**: download the `.vsix` from a [GitHub release](https://github.com/NaderDweik/dualcode/releases) and run **Extensions: Install from VSIX…**.

Needs VS Code 1.90 or newer, or an editor built on it.

## Team and roles

Four built-in roles each have an ordered list of models: **lead** (plans, decides, final pass), **supervisor** (medium work), **worker** (builds from a spec) and **reviewer** (verifies every package). A step goes to the best fit with the most room left in its plan, and the log says why.

On the Team tab you can:
- reorder each role by dragging, turn models on and off, and set a reasoning effort per model per role;
- pick from every model of every connected CLI (Claude, Codex and Antigravity list their models live);
- add your own roles: a *Builds* role the lead can assign packages to, or a *Checks* role that reviews every package after the reviewer;
- edit the **Playbook**, the rules every model follows (quality bar, evidence, root causes, token discipline, hard boundaries).

### More than one subscription

Click **+** next to the account rings in the header, or use **Add a subscription or provider** at the bottom of the Usage tab.

- **+ Claude** / **+ Codex**: copies that CLI's models onto a new sign-in folder (`~/.claude-2`, `~/.codex-2`, …), places each copy right after its original in every role, and opens a terminal to sign in with the other account.
- **+ Other provider**: adds Antigravity, Cursor Agent, OpenCode, Copilot, Qwen, Aider, Ollama, LM Studio, or a **custom command**. Gemini and Copilot can also take a second account; the others keep one sign-in per computer.
- **Remove** on an account's Usage card takes it out again. The sign-in folder is kept.

### Settings as JSON

```jsonc
"dualcode.profiles": [
  { "id": "opus",   "cli": "claude", "model": "opus",   "roles": ["lead"] },
  { "id": "sonnet", "cli": "claude", "model": "sonnet", "roles": ["supervisor", "reviewer"] },
  { "id": "haiku",  "cli": "claude", "model": "haiku",  "roles": ["worker"] },
  // A second Claude subscription: its own sign-in folder.
  { "id": "opus-2", "cli": "claude", "model": "opus", "configDir": "~/.claude-2", "roles": ["lead"] },
  { "id": "codex",  "cli": "codex",  "effort": "high", "roles": ["worker", "reviewer"] },
  { "id": "agy",    "cli": "antigravity", "model": "gemini-helium", "effort": "medium", "roles": ["worker"] },
  // Any CLI that reads a prompt on stdin and prints an answer.
  { "id": "local",  "cli": "stdio", "command": "my-agent", "args": ["--quiet"], "roles": ["worker"] }
],
"dualcode.roles": { "lead": ["opus", "opus-2", "codex"] }
```

Claude Code runs headless, so it cannot ask before running a command. To let it run your build and tests during build steps, list them in `dualcode.claudeAllowedTools`, for example `["Bash(npm test:*)", "Bash(npm run build:*)"]`. Codex runs commands inside its workspace sandbox. Antigravity edits files; its shell commands are declined in headless runs, and DualCode runs your project's checks itself.

Other settings: `dualcode.approvePlan`, `dualcode.reviewBeforeApply`, `dualcode.guard`, `dualcode.background`, `dualcode.customRoles`, `dualcode.playbook`, `dualcode.chatRole`, `dualcode.reserveLeadCapacityAbove`, `dualcode.strictRoles`, `dualcode.maxParallel`, `dualcode.isolateParallel`, `dualcode.autoResume`, `dualcode.rolloverTokens`, `dualcode.rules`, `dualcode.useProjectRules`, `dualcode.progressFile`, `dualcode.idleTimeoutMinutes`, `dualcode.usageRefreshMinutes`, `dualcode.mcpServers`, `dualcode.editColors`, `dualcode.notifyWhenDone`.

## Keyboard

- **Enter** sends, **Shift+Enter** adds a line, **Alt+Enter** adds the task to the queue
- **Ctrl/Cmd+L** focuses the task box, **Ctrl/Cmd+.** stops the task
- **Alt+1/2/3/4** switches between Session, Usage, Team and History
- **@** in the task box attaches files, symbols, your selection or changes
- **Drag files** from the Explorer or your file manager onto the task box (if the editor takes the drop, hold **Shift**)
- **Ctrl/Cmd+Alt+D** opens **DualCode: Ask…** from anywhere

## Privacy and safety

- DualCode runs the CLIs you already have, on your machine, with their own sign-ins. It has no server and sends nothing anywhere itself.
- It never reads credential or auth files, and never asks for API keys.
- It never commits, pushes or deletes files on its own. It commits or opens a draft pull request only when you click **Commit** or **Draft PR** in a report.
- `.dualcode/PROGRESS.md` mirrors every checkpoint, so any person or model can see and continue the work.

## Limits

- Plan usage is what each CLI reports. Antigravity, Gemini and most others report none here, so DualCode routes around them using the errors they return.
- A step stopped mid-edit can leave partial changes. The next model is told to inspect and reconcile them; check Source Control too.
- The command guard sees a command when the CLI reports it, which can be after it ran. Claude also gets a deny list for the clearest patterns; Codex runs in its sandbox.

## Development

Plain JavaScript and the VS Code API, no runtime dependencies.

```sh
npm test          # 345 offline tests: routing, limits, failover, resume, usage parsing, every CLI's stream, the panel, the terminal command
npm run check     # syntax check
npm run package   # builds the VSIX with @vscode/vsce
node bin/dualcode.js --help   # the terminal command, from source
```

The terminal binaries are built by `.github/workflows/cli-release.yml` with `bun build --compile` when a release is published, and attached to it with a `SHA256SUMS` file. The installers are in `install/`.

`test/fake-cli.js` stands in for the CLIs, so tests need no accounts. `scripts/preview.js` renders the panel with mock data in headless Chromium; `scripts/showcase.js` builds the images above from those renders.

Created by Nader Dweik. MIT licensed.
