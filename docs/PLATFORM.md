# DualCode as a platform

Plugins, team policies, the MCP server, the eval suite and the settings that go with them.

## Plugins

A plugin adds a step or a rule at the same hook points the built-in features use. It is a CommonJS file:

```js
// ~/.dualcode/plugins/lint-after-build.js
module.exports = {
  name: 'lint after every build step',
  hooks: {
    stepEnd: async ctx => {
      if (ctx.step.phase !== 'work') return;
      const r = require('node:child_process').spawnSync('npx', ['eslint', '--quiet', '.'], { cwd: ctx.cwd, encoding: 'utf8' });
      if (r.status) ctx.log?.({ kind: 'warn', text: 'eslint: ' + r.stdout.trim().split('\n')[0] });
    }
  }
};
```

`/plugins new` writes this example for you. `/plugins` lists what is loaded.

| Where | Loaded |
|---|---|
| `~/.dualcode/plugins/*.js` | always: these are yours |
| `<project>/.dualcode/plugins/*.js` | only with `"projectPlugins": true` in your **user** settings. A cloned repo never runs code just by being opened |

Hook points and what their `ctx` carries are listed at the top of [`src/hooks.js`](../src/hooks.js). The most useful ones:

| Hook | When | Typical use |
|---|---|---|
| `request` | a task is about to start | push to `ctx.notices`, or throw to refuse it |
| `prompt` | before any step's prompt is sent | append house rules to `ctx.text` |
| `stepEnd` | after a step is accepted | run a linter, a type check or a security scan |
| `event` | each tool call or command of a builder | stop on a pattern with `ctx.halt(Promise.resolve('stop'))` |
| `taskEnd` | once per finished task | add fields to `ctx.report`, post to a webhook |

A hook that throws is caught and logged; it never stops a run. A file that fails to load is skipped with a notice.

## Team policy: `.dualcode/policy.json`

Commit this file to make DualCode stricter for everyone who works in the repo. It can only tighten, never loosen, so DualCode reads it from any folder, in the terminal and in the editor.

```json
{
  "stopOn": ["migrations/", "infra/"],
  "taskBudget": "400k",
  "allowCli": ["claude", "codex"],
  "requireChecks": true,
  "approvePlan": true
}
```

| Key | Effect |
|---|---|
| `stopOn` | added to each person's own list: the team asks before editing these paths |
| `taskBudget` | the lower of this and the person's own budget |
| `allowCli` | other coding CLIs are turned off in this folder (the run log says which) |
| `requireChecks` | trust checks, test proofs, regression watch and cross-vendor review stay on |
| `approvePlan` | every plan waits for approval |

## Per-folder settings: `.dualcode/settings.json`

Plain keys (no `dualcode.` prefix). Only keys that cannot start a program are read from a folder: `eco`, `rules`, `maxParallel`, `approvePlan`, `fastPath`, `leanAsk`, `taskBudget`, `loopBreak`, `trustChecks`, `crossReview`, `trackRecord`, `pacing`, `stopOn`, `testImpact`, `learnFromReviews`, `localFirst`, `monorepo` and a few more. Anything else is skipped with a notice and belongs in your user settings.

## New settings in 1.3

All default to on unless marked.

| Setting | What it does |
|---|---|
| `fastPath` | small, clear tasks skip the plan and go straight to one builder and one review |
| `leanAsk` | questions get a read-only answer with only Read, Grep and Glob loaded |
| `taskBudget` | (off) stop a task after this many tokens, e.g. `"400k"` |
| `loopBreak` | restart a step whose command fails the same way three times |
| `trustChecks` | flag secrets and made-up imports in new lines |
| `proveTests` | run new tests against the old code (trusted folders only) |
| `regressionWatch` | rerun the checks on the finished tree when a task had several packages (trusted folders only) |
| `crossReview` | prefer a reviewer from a different vendor than the builder |
| `trackRecord` | steer routing by each model's first-try pass rate per kind of work |
| `learnFromReviews` | remember why reviews sent work back and tell later build steps |
| `testImpact` | checks run only the tests that touch the change |
| `pacing` | warn at task start when a plan window is running ahead of pace |
| `monorepo` | tell the planner about workspace packages and package-scoped checks |
| `localFirst` | (off) send read-only steps to a local model (Ollama, LM Studio) first |
| `stopOn` | (empty) paths to ask about before editing |
| `prices` | (empty) your own per-million-token prices for the savings line, e.g. `{"sonnet": [3, 15, 0.3, 3.75]}` |
| `screenReader` | (off) plain output: no redraws, no animation. Also `--screen-reader` |
| `screen` | `full` (default) draws the whole window: drag to copy, wheel to scroll back, click links. `classic` keeps the inline mode. Also `--classic` |
| `answerStyle` | `normal`, `concise`, `explanatory` or `learning`. `/style` for one session |
| `reuseSessions` | (on) a fix after a failed review continues the builder's session with a short prompt |
| `notify` | `auto` (the terminal's notification, else the system's), `always`, `off` |
| `addDirs` | (user settings only) more folders the team may work in. `/add-dir` for one session |
| `hooks` | (user settings only) shell commands in Claude Code's hook format: `UserPromptSubmit`, `PostToolUse`, `SubagentStop`, `Stop` |
| `statusLine` | (user settings only) a command whose first output line shows in the status bar; gets the session as JSON on stdin |
| `runMouse` | (on in full screen) click agents in the live panel. `false` turns it off |
| `warmCli` | warm the coding CLIs when a session opens, so the first message starts faster |

## MCP server: `dualcode mcp`

Any MCP client can hand DualCode a task. Two tools:

- `dualcode_run { prompt, folder?, team? }`: a question or a task, run exactly as in the terminal; returns the report, the files changed and the confidence line.
- `dualcode_status { folder? }`: connected CLIs, plans and how much of each is left.

Claude Desktop (`claude_desktop_config.json`), Cursor and Zed all take the same shape:

```json
{ "mcpServers": { "dualcode": { "command": "dualcode", "args": ["mcp"] } } }
```

## Eval suite: `npm run eval`

`scripts/eval/tasks.js` holds small tasks, each with a tiny repo and a check that decides pass or fail by itself: fix a failing test, add a function with tests, rename a symbol, add a CLI flag, answer a question about the code. `npm run eval` runs them all in fresh temporary repos with your connected CLIs and prints pass/fail, time and tokens. The JSON report goes to `~/.dualcode/evals/` so you can compare runs before and after a change.

```sh
npm run eval                       # all tasks
node scripts/eval/run.js rename-symbol --eco eco --keep
```

It does real work on your plans, so run it on purpose.
