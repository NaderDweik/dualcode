# Changelog

## Unreleased

A full review pass: every command was run in a real terminal, side by side with Claude Code, and what was broken or clumsy is fixed.

**New: /voice**
- Hold Space in an empty box and talk. The words appear in the box as you speak, about twice a second (whisper-server keeps the model loaded while you use voice, and Silero speech detection keeps room noise from turning into made-up words); let go and they stay there to edit before Enter. A tap records until the next Space or Enter, Esc cancels. A live meter shows it is hearing you.
- Speech becomes text locally with whisper.cpp (one-time setup: `/voice` offers to install it and download the 142 MB model). Language is detected each time, or fixed with `/voice lang en`. Silence is not sent to the model, so it does not make up words.

**Fixed**
- **/race works.** Races failed in any folder DualCode had run in before (git refused the snapshot); the track, the result cards and the leaderboard now show. A retry never resumes a session inside a deleted race worktree. Codex commands show as the command itself, not `/bin/zsh -lc "…"`. Two identical builds are a tie, not a fake win.
- **Esc on a quick answer** stops it at once. Before, it started a full answer in its place. Quick answers also stop when DualCode closes, so a closed terminal no longer leaves a CLI running and spending.
- `/mode` no longer opens `/model` (exact names win). `/sound` and `/gc` no longer crash. `/hook` asks before installing. `/export` refuses to write an empty file. `/replay` plays this folder's runs.
- Questions behind a lead-in ("in two bullets, what does…?") get a quick answer instead of a team run; "can you fix it?" is work.
- A pasted DualCode answer asks before it is sent back as a task.
- **Commands typed while a task or replay runs** stay separate. Before, two typed-ahead commands could merge into one and start the wrong thing. Esc stops `/replay`.
- **The plan question takes commands.** At "Build this plan?", `/approve` builds the plan, `/todos` lists it and `/close` keeps it for later. Before, the lead read them as changes and wrote a new plan.
- `/review` and `/security-review` run read-only and answer in place, without a "Shipped" card. `/ci` explains an empty diff (you are on the base branch, or there are no commits beyond it).
- The fast path runs the project's tests itself, so it no longer ends with "no test command ran". The spinner no longer shows "undefined".
- `/init` counts `.dualcode/RULES.md` as a change. Docs-only tasks are no longer marked down for running no tests. A fix that puts the code back as committed is no longer reported as "new tests do not fail without the change".

**Fewer tokens**
- `/fix-tests` runs the suite here first: nothing is spent when it passes, and the team gets the failures up front.
- `/changelog`, `/resolve` and small races go straight to one builder, with no planning step. Adding a small method or helper takes the fast path.
- `/compact` really starts the next answer fresh. `/context` shows how big the chat session is.

**Cleaner screen**
- A compact welcome like Claude Code's: the wordmark with the version, providers and folder beside it. No box.
- **Celebrations** (`/config`): subtle by default, with a short confetti and at most one line for a level or badge. Boss fights and jackpots only with "full".
- `?` shows every shortcut in columns. "Left for later" drops housekeeping (commit, push, logs). The race replaces the team map while it runs.
- Signed-out accounts leave `/model`, `/agents` and the welcome list; `/accounts` signs them in or removes them, and the reminder shows once a day, also across sessions.
- A bare `/` lists the work commands first (`/review`, `/explain`, `/fix-tests`, `/init`), and setup commands after them. `?` fits its columns on an 80-column terminal without cutting lines off.
- **A shorter menu.** Task commands (`/approve`, `/pause`, `/why`, `/todos`…) show only when they apply. Extras (`/boss`, `/office`, `/coffee`, `/wrapped`…) still work, but stay out of the list until you type their full name. `/replay chat|office|boss` replays those views. `/model` lists each model once when two accounts of the same CLI have it, and picks the account with the most room.
- `/usage` no longer repeats "shows no usage numbers". Pace reads "at this pace it fills up in 3 days (18h before the reset)".

**Better commands**
- `/accounts` manages every subscription in one list. `/usage` offers to sign in or remove signed-out accounts.
- `//usage` works like `/usage`, and a typo suggests the command ("/stauts · Did you mean /status?"). `/export` saves to `.dualcode/exports/`, which git ignores, so `git add .` does not commit it.
- `/diff` shows your own uncommitted changes when no task changed files. `/commit` offers an earlier task's changes that are still uncommitted.
- `/release-notes` shows this version's notes. `/tab` opens a real tab in Ptyxis, GNOME Terminal, Konsole, WezTerm, kitty, iTerm and Terminal.app.
- `/config` gains answer style, builder context, notifications and celebrations. `/permissions` folds the common dev tools into one row, and read-only commands (grep, head, cut…) into another; with full access on, your rules are one row. `/pr-comments` explains what is missing (gh, sign-in, remote, pull request). `/map` hides tool folders.

## 1.4.0

More out of every model and fewer tokens doing it, tasks that come back by themselves, and the Claude Code and Codex features DualCode was missing.

**Better answers, fewer tokens**
- **A fix continues its own session.** When a review fails, the builder continues the session it built in with a short fix prompt (the findings and the failing check), not a full re-brief. It keeps everything it read, so the retry is faster and costs a fraction of the tokens. If that retry also fails, the next one starts fresh. `"reuseSessions": false` turns it off.
- **"think hard", "think harder", "ultrathink"** in a message raise the model's effort for that task (high, xhigh, max), and "don't overthink" lowers it, on every CLI that has an effort dial. Quick answers follow it too.
- **Answer styles.** `/style` picks how answers are written: concise, normal, explanatory (the answer and the why) or learning (step by step, with small exercises). `"answerStyle"` keeps one.

**Comes back by itself**
- **A task waiting for a plan reset continues even after you close DualCode.** When the session ends with a task waiting, DualCode asks the OS to run it at the reset: a systemd user timer on Linux, a launchd agent on macOS, a scheduled task on Windows (a small background waiter elsewhere). Opening DualCode in the folder first takes it back into the session.
- **Startup tells you what is unfinished**, and `/resume` (or `dualcode -c`) continues it.
- **Desktop notifications** when a long task finishes, a plan is ready or a comeback run is done. In a terminal, the terminal's own (Ptyxis, GNOME Terminal, iTerm2, WezTerm, Ghostty, kitty, Windows Terminal); otherwise the system's. `"notify": "off"` turns them off.

**Claude Code and Codex parity**
- `dualcode -c` continues the open task or the last conversation; `dualcode -r` picks one.
- `dualcode -p "task"` prints only the answer, for scripts and CI. `--output-format json` prints one result object (answer, models, tokens, time); `stream-json` prints every step as it happens.
- **Your own slash commands**: a Markdown file in `.dualcode/commands/` or `.claude/commands/` (or the same under your home) is a command. `$ARGUMENTS`, `$1`…`$9`, `description` and `argument-hint` frontmatter, subfolders as namespaces (`/git:pr`). Your Claude Code commands work as they are.
- **Your subagents join the team**: `.claude/agents/*.md` and `.dualcode/agents/*.md` in the project become roles the lead can give packages to, with the file as their brief. `kind: check` makes one a check after every review.
- **Hooks**, in Claude Code's format: `UserPromptSubmit` (exit 2 blocks, output adds context), `PostToolUse` with a matcher (exit 2 stops the task), `SubagentStop`, `Stop`. User settings only.
- **Ctrl+R** searches what you sent before.
- `/add-dir` lets the team also work in another folder (Claude Code and Codex `--add-dir`, Gemini `--include-directories`); `"addDirs"` keeps them.
- `/security-review` reviews your uncommitted changes for real, exploitable issues. `/pr-comments` shows the review comments on the branch's pull request, with no tokens spent.
- `"statusLine"`: your own command's output in the status bar, with the session as JSON on stdin.

## 1.3.0

Spend less, trust the report, and run DualCode from anywhere.

**Full screen, like Claude Code**
- DualCode now draws the whole terminal window itself. **Drag to select and it is copied when you let go.** Double-click copies a word or file path, triple-click a line.
- **Scroll back** with the wheel or Shift+PgUp/PgDn. A bar shows how many lines are below; Esc or any key jumps back.
- **Middle-click** pastes the selection, **right-click** copies the selection or pastes the clipboard, **Ctrl+V** pastes text or a screenshot (saved as an `@` file).
- **Click** a link, URL or file path to open it (in VS Code or Cursor at the line when they are installed).
- Clicks still reach the menus and the agent panel, and a resize re-wraps the conversation.
- When you quit, the whole conversation is printed into your terminal, so it stays in your scrollback.
- `!` commands print their output (in colour) into the conversation; editors and other full-screen programs get the normal screen while they run.
- `--classic` or `"screen": "classic"` keeps the old inline mode. Shift+drag still gives the terminal's own selection.

**Spend less**
- **Fast path**: a small, clear task skips the plan and the final pass. A one-line fix went from about 360k tokens to about 60k.
- **Lean answers**: questions get a read-only model with only Read, Grep and Glob loaded, about 12k tokens instead of 57k.
- **Token budget**: `--budget 400k`, `/budget` or the `taskBudget` setting stops a task at a limit.
- **What it saved**: the finish card shows the task's cost at API prices and what it would have cost on Opus for every step. `/stats` keeps the total. Your own prices go in `prices`.
- **Test impact**: checks run only the tests that touch the change (node --test, Jest, Vitest, pytest). The full suite still runs at the end.
- **Loop breaker**: a command that fails the same way three times restarts the step with a note.
- **Forecasts**: `/usage` says when each window will be full at this pace. A task start warns when a plan is running ahead, and when a team member is signed out.
- **Outage fallback**: an overloaded or unreachable provider rests for 5 minutes while its steps go to another vendor.
- **Local first** (`localFirst`, off by default): reviews go to Ollama or LM Studio first.
- The coding CLIs are warmed when a session opens, so the first message starts faster. `dualcode bench` shows where the time goes.

**Trust the report**
- A **confidence line** ends every report: high, medium or low, and why.
- **Secrets and made-up imports** in new lines are flagged to the reviewer and shown in red.
- **New tests are proved** against the old code. Tests that pass there do not test the change.
- **Regression watch**: with several packages, the checks run again on the finished tree.
- **Cross-vendor review**: a different vendor reviews the builder's work.
- **Track record**: each model's first-try pass rate per kind of work steers routing.
- **Lessons**: when a review sends work back, the reason is remembered for later build steps in the same project.
- Each changed file in the report says which package changed it. `/why <file>` explains one file.

**Git and CI**
- `/diff`, `/open`, `/commit` (or `/commit split`, one commit per package), `/pr` (a draft PR with the report), `/review [PR]`, `/resolve`, `/changelog`.
- `dualcode ci` reviews a branch against its base and exits 1 on FAIL. `/hook` installs it as a pre-push hook.
- `/card` copies a markdown summary of the task. `/badge` gives you the README badge.

**Control**
- `/approve 1,3` builds only some packages. `/edit` opens the plan in `$EDITOR`. `/mine 2` takes a package yourself. `/pause` stops the run.
- `stopOn`: paths the team must ask about before editing.
- `/queue <task>` and `dualcode queue` run tasks one after another and wait for plan resets in between.
- `dualcode watch`, `/tmux` and `/tab` let you follow a run or open another session.

**Terminal**
- Paths in reports are clickable in terminals that support links (iTerm2, WezTerm, kitty, GNOME Terminal, Windows Terminal, Konsole).
- Ctrl+K on an empty prompt opens every command, filtered as you type.
- `--screen-reader` (or `screenReader`) prints plain lines with no redraws or animation.
- A live token count appears in the status line.

**New ways in**
- `dualcode mcp` runs DualCode as an MCP server for Claude Desktop, Cursor, Zed or another agent.
- `dualcode demo` is a 30-second tour of a team task with no sign-in. `--cast` saves it as an asciinema recording.
- `dualcode dashboard` shows your numbers as a local web page. `dualcode audit` exports the task history as markdown or JSON lines.
- A Neovim plugin is in `extras/nvim`.

**Platform** (see docs/PLATFORM.md)
- **Plugins** in `~/.dualcode/plugins`, using the same hook points as the built-in features. A project's own plugins load only if you turn them on in your user settings.
- **Team policy**: a committed `.dualcode/policy.json` can only make DualCode stricter. It sets paths that need asking, a token cap, allowed CLIs, required checks and plan approval.
- Per-folder settings can also live in `.dualcode/settings.json`.
- **Monorepo**-aware plans, with package-scoped checks for npm, yarn, pnpm, Cargo and Go workspaces.
- The repo map re-reads only the files that changed between commits.
- `npm run eval`: small tasks with checks that decide pass or fail by themselves, to compare runs.

## 1.2.4

- Fast downloads: each release is mirrored on Cloudflare in 20 MB parts. `/update`, `dualcode update` and the install scripts take the mirror first (in some places 50 times faster than GitHub), check the SHA-256 of the whole file, and fall back to GitHub if the mirror is missing or fails.

## 1.2.3

- When a newer DualCode is out, a green note under the input says so: `↑ 1.2.4 is out · /update`. The check runs in the background at most every 6 hours.
- `/update` installs it from inside the session, with the live download bar.
- The install scripts (macOS, Linux and Windows) draw the same bar: percent, size, speed and time left.

## 1.2.2

- `dualcode update` shows a live progress bar while it downloads: percent, size, speed and time left, then how long it took.

## 1.2.1

- Smaller downloads for the terminal app: about 58 MB instead of 161 MB. Releases now carry `.xz` and `.gz` copies; the installers and `dualcode update` take the smallest one this machine can unpack, check its SHA-256, then unpack it. The raw binaries stay, so older versions still update.
- The Windows installer no longer shows the PowerShell progress bar, which made the download many times slower.

## 1.2.0

The terminal app comes alive.

- **The live panel moves.** A team map shows the lead and every builder and reviewer, each with a face (idle, busy, done, or sad after a failed review) and pulses along the lines; a diamond flies from builder to reviewer at each handoff. Each package gets a heartbeat sparkline and a pop when it is done; reviews land as an **✓ APPROVED** or **✗ CHANGES** stamp. Progress runs as a train in the builders' colours, plan gauges sit beside it and blink red at 90%. The lines each builder is writing stream in under the panel. Errors make the title glitch.
- **A finish card** under every finished task: packages verified, files, time, tokens and plan use, in a gradient frame, with confetti in the team's colours. Images the task made are shown inline in kitty and iTerm2.
- **A scene above the input box** (`/vibe`): the sky by the hour (sunrise, clouds, golden hour, the night sky with tonight's real moon and shooting stars) and the holidays of many cultures: Christmas, New Year, Ramadan, Eid al-Fitr, Eid al-Adha, Islamic New Year, Easter (both dates), Hanukkah, Lunar New Year, Nowruz, Diwali, Holi, Thanksgiving, Halloween, Día de Muertos, Mexican Independence Day, Cinco de Mayo, the 4th of July, Valentine's, St Patrick's, Earth Day, Pi Day and Programmers' Day. The greeting uses your name, and the wordmark and frames take the holiday's colours.
- **A pet lives at the right of the input box.** It wanders, blinks, wags its tail, watches you type, sleeps when you're away and wears a hat for the season. When a task ships it jumps and talks in a speech bubble (its mouth moves with the words); when one fails it gets a little rain cloud. `/pet` opens a menu with your pet live at the top: pet it, feed it, rename it, and use ←→ to pick its kind (cat, dog, bunny, fox, bear, panda, frog, robot, ghost, blob), its colour (rainbow included) or hide it. `/pet name Luna`, `/pet kind fox` and `/pet colour mint` work too.
- **Levels, streaks and badges.** XP for every task and message, seven ranks from Prompt Kid to Legend of the Terminal, a daily streak 🔥 in the status bar and 23 badges (Night Owl, Speedrun, Squad Goals, Friday Deployer…). `/stats` shows them.
- **`/wrapped`**: your year as a full-screen story. **`/share`**: saves it as a card image to post.
- **`/birthday MM-DD`**: on the day, the team bakes you a cake. DualCode has a birthday too.
- **Live weather** (opt-in, `/config`): rain, snow, storms or fog over the sky scenes.
- Easter eggs: try the Konami code, say thank you, ask for 42, `sudo` a task, deploy on a Friday afternoon, `/rubberduck`, `/coffee`. Some tasks hit the jackpot.
- **Aura.** Every finished task earns aura, shown as a "+N aura" pop; the input box border takes the colour of your aura rank.
- **`/groupchat`** (`/gc`): the last run retold as the team's group chat, each model in its own voice. **`/boss`**: the last fix as a boss fight, one HP bar per package; approvals hit, rejected reviews strike back.
- **`/office`**: watch the last run as the team passing work desk to desk in a pixel office. The pet has a pixel style too (`/pet style pixel`).
- **`/replay`**: every run is saved; play the last one back at 10×, or `/replay export` to write an asciinema `.cast` file to share.
- **`/map`**: your codebase as a galaxy, folders as star clusters; files the last run touched glow. `/map src` zooms in.
- **`/race <task>`**: two models build the same task in separate git worktrees, side by side; the better build lands and a leaderboard keeps score. Uses about twice the tokens.
- **`/sound on`**: soft sound cues when a run finishes, gets blocked or fails. Off by default; no sound files, made in code.
- Faster drawing: synchronized output and only changed lines are redrawn, so nothing flickers. A light theme for light terminals, picked automatically.
- Settings: `motion` (full, reduced, off; also `NO_COLOR`, `DUALCODE_MOTION=0`), `theme` (auto, dark, light), `vibe`, `weather`, `birthday`.
- Fixed: the welcome card listed providers that are installed but not signed in. They are now summed up in one line with `/connect`.
- Fixed: agents in the team map could swap places while running. The map now has a blank row under it, so it doesn't run into the agent list.

## 1.1.8

- **`/mcp`**, like Claude Code's: the MCP servers your builders can use. Each server is started and checked live, showing how many tools it has or why it failed. Add one from a list of well-known servers (Playwright, Chrome DevTools, Context7, filesystem, memory, sequential thinking, fetch) or any command, pick which roles use it, check it again, or remove it. Saved in `~/.dualcode/settings.json`.
- A server added with `/mcp` is allowed for Claude Code builders (`mcp__<server>`), so headless runs can call its tools without being refused.
- In eco mode a role keeps the servers you gave it in `/mcp`. Before, eco removed every MCP server from all roles except the lead.

## 1.1.7

- **Full access**, like `--dangerously-skip-permissions`: builders never stop to ask. Turn it on in `/permissions`, `/config`, the "needed approval" question, or with `"fullAccess": true` in `~/.dualcode/settings.json` (`dualcode.fullAccess` in the editor). Each CLI gets its own switch: Claude Code `bypassPermissions`, Codex `--dangerously-bypass-approvals-and-sandbox` (no sandbox, so it can start dev servers and reach the network), Gemini and Qwen `yolo`, Antigravity `--dangerously-skip-permissions`. Plans and reviews stay read-only. A red "⚠ full access" in the status line shows it is on.
- Fixed: allowing a refused command could save pieces of a script as rules. 1.1.5 split a command at `;`, `|` and `&&` even inside quotes, so `node -e "const a = 1; for (…)"` became rules like `Bash(const:*)`. One such rule makes Claude Code refuse to start ("…was read as a value of --allowedTools"), so every Claude step and chat failed. Commands are now split the way the shell splits them: quotes, `( )` groups, `$( )`, `2>&1` and loops are understood, and only real command names become rules.
- Broken rules already saved are ignored, so a bad entry can never stop Claude Code again. `/permissions` shows only the rules in use.

## 1.1.6

- **Type while the team works**, as in Claude Code. The input box stays under the live panel. A message goes to the team as a note that its next step reads, so you can correct course without stopping. Pick an agent first and the note goes to that agent only. Commands (`/usage`, `!ls` and the rest) wait in a queue and run when the task is done.
- **See what each agent is doing.** ↑↓ or a click picks an agent in the live panel; ⏎ or a second click opens it: the whole goal, who builds and reviews it, the files it touched and the latest of what it is writing or running. Esc closes it; Esc again interrupts the run.
- **`/resume` lets you choose.** It lists the open task and your earlier tasks and questions in this folder, newest first, with their title, result and time (Today, Yesterday, This week, Older), and you can type to filter. The open task continues where it stopped; an earlier one comes back as context, with a short recap, and your next message continues from it.
- Fixed: Esc while a run was on screen sometimes waited for the next key, so Esc followed by `/` was read as Alt+/.

## 1.1.5

- **Commands a builder needs are no longer a dead end.** Claude Code builders run headless, so a command that needs approval was refused and the task ended "Blocked". Now DualCode shows the refused commands and asks, like Claude Code: allow these, allow every shell command, or not now. Allowing saves the rule and continues the task by itself. When a task finished anyway, the same question allows the command for the next task.
- **`/permissions`** lists what builders may run without asking, removes rules, and adds the common dev tools (npm, npx, node, pnpm, yarn, bun, python3, pytest, cargo, go, make, git status/diff/log) in one step.
- Fixed: a long run left a block of empty lines on screen (one for every command and tool call it hid).
- The team summary after a run uses the window's width instead of cutting goals at 60 characters, and plan steps wrap instead of running past the edge.

## 1.1.4

- **`/connect`.** Pick a provider with ↑↓ or the mouse: Claude Code, Codex, Antigravity, Gemini CLI, Qwen Code, Copilot CLI, Cursor Agent, OpenCode, Aider or Ollama. DualCode installs it if it is missing (after you say yes), runs the CLI's own sign-in in your terminal, checks that it worked, lets you choose the model it runs, and adds it to the team. Pick a CLI you already have to add a second account; it signs in to its own folder and runs side by side with the first. A connected account opens a menu: sign in again, change its model, turn it off, or remove it. The welcome card points to it.
- **Every command is a menu.** `/help` lists every command and runs the one you pick. `/agents` sets who goes first in each role. `/config` changes settings with ←→ and saves as you go. `/login`, `/eco`, `/mode`, `/memory` and `/doctor` (which offers to install or sign in what is missing) open menus too; `/undo`, `/close` and `/approve` ask before they act.
- **Menus take keys that arrive together** (key repeat, fast typing), show the whole note of the chosen row in a narrow window, and give the terminal back cleanly after another CLI used it.
- Settings changed in the terminal are saved in `~/.dualcode/settings.json`.

## 1.1.3

Everything in 1.1.2, with the terminal binaries built this time.

- The Apple Silicon (macOS arm64) binary is now built and signed on Linux, like the others, so a release no longer waits for a hosted Mac that may never start. 1.1.1 and 1.1.2 shipped without binaries for this reason.
- `/model` lists the Claude models even when Claude Code is installed somewhere DualCode does not look.

## 1.1.2

- **A new session screen.** A gradient wordmark, a bordered input box that stays put, a status bar with the mode and each account's usage, your messages on a soft band, and a breathing star with a light sweeping across "Building…" and a progress bar while the team works.
- **Claude Code's commands and keys.** Type `/` for a menu with descriptions: `/usage` (bars and reset times per account), `/cost`, `/model`, `/status`, `/doctor`, `/config`, `/agents`, `/init`, `/memory`, `/review`, `/context`, `/todos`, `/export`, `/clear`, `/rewind`, `/login`, `/bug` and the rest. `@` completes file names, `!` runs a shell command, `#` saves a project rule, Shift+Tab switches between auto, team, plan and chat, Esc interrupts a run, Esc Esc clears the input, `\` Enter and Alt+Enter add a line, Up and Down go through history.
- **`/model` picks the chat model from every connected provider.** It reads what each CLI offers right now (Codex and Antigravity list their own models, Ollama its local ones, Claude Code its documented ones; other CLIs show the models in your profiles), grouped by account, with each model's description and effort levels. ↑↓ or the mouse to choose, ←→ or a click on ‹ › for effort, type to filter, Enter or a second click to pick. The choice runs on that account's sign-in and limits, shows in the status bar, and is remembered. `/model gpt-6.2-sol` picks by name; `/model auto` goes back.
- **The mouse works in lists.** Click a command in the `/` menu to run it, a file in the `@` list to insert it, and scroll with the wheel. Mouse tracking is on only while a list is open, so selecting text still works.
- **The welcome card shows the real models**: Codex shows the model it runs (your default from its config) instead of "codex", plus how many models each provider offers.
- **"hi" costs about 1k tokens, not 30k.** Small talk goes to the cheapest Claude model with no tools, MCP servers or skills loaded, and the reply streams in as it is written (about 2 s).
- **Resizing the window repaints cleanly.** The screen is redrawn at the new width (welcome card, messages, answers and the input box) instead of leaving stacked boxes behind.
- **Several sessions in one folder.** The folder is locked only while a task runs, and a closed terminal always frees it.
- Fixed: `--approve-plan` in a terminal crashed at the "Build this plan?" question.

## 1.1.1

- **A real terminal UI.** A header card with your team, a live team panel while it works (every package, who builds it, who reviews it, a clock), answers and reports rendered from markdown, and a summary of who did what above each report.
- **Questions get a quick answer, tasks go to the team.** "hi" or "why is login slow?" answers in seconds with one model; "fix the failing tests" is planned, built and reviewed. `/chat`, `/team` and `/auto` switch, and `--team` forces a task from the command line.
- **`dualcode` opens a session.** Run it with no task and you get a prompt in your project: type tasks one after another, `/chat` for quick answers (or `/chat <question>` for one), `/status`, `/resume`, `/approve`, `/undo`, `/close`, `/clear`, `/help`. Pasted text stays one entry. Ctrl-C stops a running task; at the prompt, Ctrl-C twice or Ctrl-D leaves. `dualcode --chat` with no question opens the session in chat mode.

## 1.1.0

- **DualCode in the terminal.** `dualcode "task"` runs the same team as the extension from any terminal: the lead plans, workers build in parallel, a reviewer verifies, and the lead does a final pass, with a live status line and the same final report. Also `--chat` for a quick answer, `status`, `resume`, `approve`, `undo`, `close` and `update`. Tasks can come on stdin. Ctrl-C stops after the current step is saved.
- **One binary, nothing to install first.** Built with `bun build --compile` for macOS (Apple Silicon and Intel), Linux (x64 and arm64) and Windows. Install with `curl -fsSL https://naderdweik.com/dualcode/install.sh | bash` or `irm https://naderdweik.com/dualcode/install.ps1 | iex`. Every download is checked against the release's SHA-256 sums, by the installers and by `dualcode update`.
- **Same settings everywhere.** The terminal reads your editor's DualCode settings and `~/.dualcode/settings.json`. A project's `.vscode/settings.json` may tune a run but cannot choose which commands run.

## 1.0.0

DualCode 1.0: the first stable release. Everything below, from 0.8 on, ships in it.

- **Antigravity CLI (`agy`).** Google's successor to Gemini CLI for personal accounts is a first-class provider: plan, build, review and chat, live model list (`agy models`), effort levels, resume by conversation id. Tested end to end alone and in a mixed team (Claude leads, Antigravity builds, Codex reviews). It replaces Gemini in the default team. Antigravity may run read-only checks and tests (`git diff`, `npm test`, …) during a step; anything else stays declined, and an empty answer after a declined command hands the step on instead of stalling.
- **Gemini CLI retirement is explained.** When Google refuses a personal account ("no longer supported for Gemini Code Assist for individuals"), DualCode marks the account and points you to Antigravity instead of retrying.
- **New README, images and GIFs**, including a "Tested on real accounts" table.

- **Add a subscription in one click.** A **+** next to the account rings (and a card on the Usage tab) adds a second Claude or Codex account: its models are copied onto `~/.claude-2` (or `~/.codex-2`), placed after the originals in every role, and a sign-in terminal opens. Extra accounts show as C2, X2 and can be removed from their Usage card. **Other provider** adds any coding CLI the same way: Gemini, Cursor Agent, OpenCode, Copilot, Qwen, Aider, Ollama, LM Studio, or a custom command.

**A calmer panel ("Conductor" redesign)**
- Models sit in the header as rings showing how much plan room is left. The one working turns, and a line draws when work passes to another model. They replace the usage bars.
- A quiet start screen: one question, an animated Plan → Build → Review → Final line, three starters and **More…**. Setup takes over only on a first run; anything else is one dismissible line.
- One row under the task box: Orchestrate | Chat and a **Run** chip that opens Run settings (Spend, Team, Model, Budget, Best of 2, Add to queue; Alt+Enter queues).
- Team tab sections fold with a one-line summary; a sliding tab indicator; new log lines rise in once; checks pop when a package is verified; wide panels keep a readable column.

**Spend less, keep quality (Eco)**
- Spend dial in the composer: Max, Balanced or Eco (`dualcode.eco`). Each step's effort follows the package's difficulty and risk; easy packages try the lightest model first and step up only when review rejects them; reviewers get the diff, not the whole files; tiny packages are merged into one step.
- The plan approval shows an estimate of what the task will use. The final report says how many fewer tokens per package you spent than in your own Max tasks in this folder, once there are at least three to compare with: measured, never assumed.
- A stable prompt prefix so the CLIs reuse their prompt cache across steps; a small repo map and the package's files instead of exploring; answers to repeated questions come from the cache.
- DualCode runs the project's own check command (tests, lint) itself from an allow-list and gives the model only the failures; tool output is capped per CLI and MCP servers are off for roles that do not need them (`dualcode.mcpForRoles`).
- Context rolls over earlier on Eco, so long tasks don't drag a huge history along.

**Know what you spend**
- Token breakdown per task and per step in the report and History; a Budget chip that stops the task at the cap you set per account; a usage forecast with a sparkline; a team scorecard with "Make first" suggestions; Eco raises effort by itself when quality drops.

**Stay in control**
- Steer a running task: notes reach the next step of that package, or **Apply now** restarts the step with your note and resumes the CLI session.
- Edit the plan before it runs: reorder, remove, rewrite packages, and pin a package to a model and effort.
- Review before it lands (`dualcode.reviewBeforeApply`): each package waits for you with an inline diff and per-hunk Accept / Reject; the final pass waits until you decide.
- Timeline with restore points: a dot per finished step; restore any point, skipping files you edited since.
- Risky-command guard and background runs (see below).

**Plans**
- Best of 2: build a package on two providers side by side in separate worktrees; a reviewer keeps the better result.
- Overnight queue: add tasks and let them run in order, waiting for plan resets and resuming after a reload, with a morning summary that links each task.
- Local models: Ollama and LM Studio can review, check and chat without plan limits (never build).

**Context and team**
- @ mentions in the task box: files, folders, symbols, your selection, git changes, problems. Drag files or folders onto the task box to attach them the same way (files outside the folder, images and names with spaces go in as a path).
- Project memory (`.dualcode/memory.md`) that every step reads and the lead extends after each task.
- Recipes (`.dualcode/recipes/*.md`) that ask for their inputs and run a saved task; three built in.
- Team chip: Fast and cheap, Best quality, Codex leads, Claude only, or your own saved teams, for the next task or as default. Export / import team settings and a project team file (secrets stripped).

**Integrations**
- Start from a GitHub issue, review a pull request (read-only), commit the task's own files or open a draft PR from the report, "Fix with DualCode" on errors and failing tests, local MCP servers per role (`dualcode.mcpServers`).

**Delight**
- Live team map in the task card; per-model edit colors in the editor gutter (`dualcode.editColors`); Replay a task and Export a self-contained HTML report; **DualCode: Ask…** (Ctrl/Cmd+Alt+D) for a quick read-only answer; a calmer completion moment.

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
