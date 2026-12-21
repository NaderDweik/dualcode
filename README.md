# DualCode

DualCode is a local sidebar extension for **Cursor** and **VSCodium** that runs Claude Code and Codex through their installed CLIs. Each CLI uses its own subscription sign-in. DualCode does not ask for API keys or copy login credentials.

## Features

- Chat with either coding agent from one sidebar. Auto mode starts with Claude and tries Codex after a detected usage limit when the Git worktree is clean.
- See commands reported by each agent, their output, and exit status in the **Terminal** tab. Open the editor's integrated terminal for interactive commands.
- See completed turns, command counts, token counts, and time recorded for each provider's current workspace session in **Stats**. Codex's reported plan window appears when available.
- Keep separate CLI sessions for Claude and Codex in each workspace.

## Requirements

- Cursor or VSCodium (VS Code compatible version 1.90 or newer)
- The `claude` and `codex` CLIs installed locally and signed in through their subscription flows

## Install

Download the VSIX from [Releases](../../releases), then run one of:

```sh
cursor --install-extension dualcode-0.3.0.vsix
codium --install-extension dualcode-0.3.0.vsix
```

Reload the editor window, click the DualCode icon in the Activity Bar, and open a project folder. The account cards show sign-in state; **Connect** opens the relevant CLI login flow.

## Keyboard

- **Enter** sends a task; **Shift+Enter** inserts a new line.
- **Ctrl+L** (or **Cmd+L**) focuses the task box.
- **Ctrl+.** (or **Cmd+.**) stops the active task.
- **Alt+1**, **Alt+2**, and **Alt+3** select Auto, Claude, and Codex.

## Limits

Stats count work run through DualCode and do not import earlier CLI history. Claude subscription usage percentage is not exposed in the panel. Agent commands are shown as reported by their CLI event streams. Auto fallback only runs after a usage limit when the Git worktree was clean before and after the failed task. Review edits in the editor's Source Control panel.

## Development

The extension uses plain JavaScript and the VS Code extension API; there are no runtime npm dependencies. Check syntax with:

```sh
node --check extension.js
node --check media/panel.js
```

Licensed under MIT.
