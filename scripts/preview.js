// Dev-only: renders media/panel.* with mock data in headless Chromium and saves screenshots.
// Usage: node scripts/preview.js <outDir>
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PW_MODULE || 'playwright');

const media = path.join(__dirname, '..', 'media');
const out = process.argv[2] || path.join(__dirname, '..', '.preview');
fs.mkdirSync(out, { recursive: true });

const THEMES = {
  dark: { bg: '#181818', vars: { foreground: '#cccccc', descriptionForeground: '#9d9d9d', 'editor-background': '#1f1f1f', 'sideBar-background': '#181818',
    'input-background': '#313131', 'input-border': '#3c3c3c', 'input-foreground': '#cccccc', 'input-placeholderForeground': '#989898',
    'button-background': '#0078d4', 'button-foreground': '#ffffff', 'button-hoverBackground': '#026ec1', focusBorder: '#0078d4',
    'progressBar-background': '#0078d4', 'textLink-foreground': '#4daafc', errorForeground: '#f85149', 'editorWarning-foreground': '#cca700',
    'testing-iconPassed': '#73c991', 'textCodeBlock-background': '#2b2b2b', 'dropdown-background': '#313131', 'dropdown-foreground': '#cccccc',
    'notifications-background': '#1f1f1f', 'notifications-foreground': '#cccccc' } },
  light: { bg: '#f8f8f8', vars: { foreground: '#3b3b3b', descriptionForeground: '#717171', 'editor-background': '#ffffff', 'sideBar-background': '#f8f8f8',
    'input-background': '#ffffff', 'input-border': '#cecece', 'input-foreground': '#3b3b3b', 'input-placeholderForeground': '#767676',
    'button-background': '#005fb8', 'button-foreground': '#ffffff', 'button-hoverBackground': '#0258a8', focusBorder: '#005fb8',
    'progressBar-background': '#005fb8', 'textLink-foreground': '#005fb8', errorForeground: '#e51400', 'editorWarning-foreground': '#bf8803',
    'testing-iconPassed': '#388a34', 'textCodeBlock-background': '#f2f2f2', 'dropdown-background': '#ffffff', 'dropdown-foreground': '#3b3b3b',
    'notifications-background': '#ffffff', 'notifications-foreground': '#3b3b3b' } }
};

const H = 36e5, now = Date.now();
const at = ms => new Date(now + ms).toISOString();
const state = {
  cwd: '/Users/you/projects/dualcode', folder: 'dualcode', trusted: true, activeFile: 'src/usage.js', running: true, busyElsewhere: false, now,
  profiles: [
    { id: 'opus', label: 'Claude Opus', cli: 'claude', model: 'opus', account: 'claude', enabled: true },
    { id: 'sonnet', label: 'Claude Sonnet', cli: 'claude', model: 'sonnet', account: 'claude', enabled: true },
    { id: 'haiku', label: 'Claude Haiku', cli: 'claude', model: 'haiku', account: 'claude', enabled: true },
    { id: 'codex', label: 'Codex', cli: 'codex', model: '', account: 'codex', enabled: true },
    { id: 'gemini', label: 'Gemini', cli: 'gemini', model: '', account: 'gemini', enabled: true }],
  chains: { lead: ['opus', 'codex'], supervisor: ['sonnet', 'codex'], worker: ['haiku', 'codex', 'gemini'], reviewer: ['sonnet', 'codex'] },
  accounts: {
    claude: { connected: true, installed: true, plan: 'Max', detail: 'Subscription', observedAt: at(-3 * 60000), checkedAt: at(-3 * 60000), windows: [
      { id: 'five_hour', label: 'Current session', appliesTo: 'all', usedPercent: 34, resetsAt: at(2.24 * H) },
      { id: 'seven_day', label: 'Weekly · All models', appliesTo: 'all', usedPercent: 12, resetsAt: at(70 * H) },
      { id: 'seven_day_opus', label: 'Weekly · Opus only', appliesTo: 'opus', usedPercent: 86, resetsAt: at(70 * H) },
      { id: 'seven_day_sonnet', label: 'Weekly · Sonnet only', appliesTo: 'sonnet', usedPercent: 3, resetsAt: at(70 * H) }] },
    codex: { connected: true, installed: true, plan: 'Plus', detail: 'Subscription', observedAt: at(-60000), windows: [
      { id: 'codex:primary', label: 'Current session', appliesTo: 'all', usedPercent: 61, resetsAt: at(1.1 * H) },
      { id: 'codex:secondary', label: 'Weekly · All models', appliesTo: 'all', usedPercent: 22, resetsAt: at(110 * H) }] },
    gemini: { installed: true, compatible: false, connected: false, detail: 'Not compatible', windows: [],
      usageDetail: 'Found /usr/local/bin/gemini, but it is not Gemini CLI. Install the official CLI, or point the profile\'s "command" at it.' }
  },
  job: { goal: 'Redesign the usage panel so it matches the plan page, and route workers away from the lead account above 80%.', mode: 'workflow', preference: 'auto', finished: false, wake: 0,
    status: 'Building · 1 of 4 packages verified', next: '', workflow: { phase: 'work', packages: [
      { index: 0, goal: 'Parse plan windows from each CLI', status: 'done', failures: 0, by: 'haiku', files: 'src/usage.js, test/usage.test.js', check: 'npm test passes with the new fixtures',
        report: 'Both CLIs now report **plan windows** through one parser. Added `parseWindows()` and fixtures for Claude and Codex.\n- Resets are converted to absolute times\n- Unknown window ids are kept, not dropped',
        review: 'Verified: ran `npm test`, 2 new tests pass; reset times match the plan page.' },
      { index: 1, goal: 'Account cards with reset countdowns', status: 'work', failures: 0, by: '', running: true, phase: 'work', files: 'media/panel.js, media/panel.css', check: 'Screenshot shows every account with its reset time',
        tail: 'Reading media/panel.js to see how the cards are built.\nEdit · media/panel.js\nThe countdown needs to stay honest between pushes, so I reuse the 30 s tick.\n$ npm test\n> node --test test/*.test.js\nok 12 - usage cards render\nok 13 - countdown rounds down\n# pass 13\nNow checking the light theme contrast.' },
      { index: 2, goal: 'Route around full per-model windows', status: 'review', failures: 1, by: 'codex' },
      { index: 3, goal: 'Workspace activity table', status: 'work', failures: 0, by: '' }] } },
  canResume: false,
  stats: { haiku: { turns: 6, failed: 0, input: 4200, output: 18400, cacheRead: 212000, cacheWrite: 9000, lastRun: now - 120000 },
    sonnet: { turns: 3, failed: 0, input: 2100, output: 6400, cacheRead: 88000, cacheWrite: 3000, lastRun: now - 600000 },
    codex: { turns: 2, failed: 1, input: 9000, output: 3100, cacheRead: 41000, cacheWrite: 0, lastRun: now - 300000 } },
  problems: [], clis: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'gemini', label: 'Gemini CLI' }]
};
state.profiles[1].configDir = '~/.claude-work';
const entries = [
  { kind: 'user', text: state.job.goal, mode: 'workflow', preference: 'auto' },
  { kind: 'route', profile: 'opus', phase: 'plan', text: 'first choice for lead · 31% of Current session' },
  { kind: 'step', profile: 'opus', phase: 'plan', text: 'Plan ready: 4 packages. Parse first, then the cards, then routing and the activity table.' },
  { kind: 'route', profile: 'haiku', phase: 'work', index: 0, text: 'first choice for worker · 32% of Current session' },
  { kind: 'command', id: 'a', profile: 'haiku', text: 'node --test test/usage.test.js', status: 'done', exitCode: 0, output: 'ok 1 - claude windows\nok 2 - codex windows\n# pass 2' },
  { kind: 'step', profile: 'sonnet', phase: 'review', index: 0, text: 'Verified: both fixtures parse; resets match the plan page.' },
  { kind: 'warn', profile: 'sonnet', phase: 'review', index: 2, text: 'Review found problems: the Opus-only window is ignored when Sonnet runs, but also when Opus runs.' },
  { kind: 'route', profile: 'codex', phase: 'work', index: 2, text: '#2 for worker · 61% of Current session' },
  { kind: 'command', id: 'b', profile: 'codex', text: 'npm test -- --grep router', status: 'running' },
  { kind: 'notice', profile: 'opus', text: 'Claude Opus hit its plan limit until 14:05. Handing the step to the next account.' },
  { kind: 'result', id: 'r1', text: 'All four packages verified.', firstLook: 'The usage tab.', deferred: ['Publish the VSIX'], files: [
    { path: 'src/usage.js', status: 'modified' }, { path: 'src/router.js', status: 'modified' }, { path: 'media/panel.css', status: 'modified' },
    { path: 'media/panel.js', status: 'modified' }, { path: 'test/usage.test.js', status: 'added' }, { path: 'src/very/deeply/nested/folder/structure/accountCardsWithResetCountdowns.js', status: 'added' },
    { path: 'README.md', status: 'modified' }, { path: 'docs/old-notes.md', status: 'deleted' }, { path: 'scripts/legacy-usage-probe.js', status: 'deleted' }, { path: 'package.json', status: 'modified' }] }
];

const report = entries.at(-1);
const COST = { accounts: [{ account: 'Claude', label: 'Claude Opus', deltas: [{ label: 'Current session', delta: 6, reset: false }, { label: 'Weekly · All models', delta: 1, reset: false }, { label: 'Weekly · Opus only', delta: 3, reset: false }] },
  { account: 'Codex', label: 'Codex', deltas: [{ label: 'Current session', delta: 2, reset: false }] }], tokens: { read: 182000, cached: 165600, written: 6400 }, durationMs: 4 * 60000 };
const hf = [{ path: 'src/usage.js', status: 'modified' }, { path: 'media/panel.css', status: 'modified' }, { path: 'media/panel.js', status: 'modified' }, { path: 'test/usage.test.js', status: 'added' }, { path: 'docs/old-notes.md', status: 'deleted' }];
const HISTORY = [
  { id: 'h1', goal: 'Redesign the usage panel so it matches the plan page, and route workers away from the lead account above 80%.', mode: 'workflow', startedAt: now - 2 * H - 4 * 60000, endedAt: now - 2 * H, outcome: 'done',
    result: report.text + '\n- Parser handles both CLIs\n- Router skips full windows', firstLook: 'The usage tab.', deferred: ['Publish the VSIX'], files: hf, cost: COST,
    packages: [{ goal: 'Parse plan windows from each CLI', by: 'haiku', status: 'done' }, { goal: 'Account cards with reset countdowns', by: 'codex', status: 'done' }, { goal: 'Route around full per-model windows', by: 'haiku', status: 'done' }] },
  { id: 'h2', goal: 'Publish version 0.6.0 to Open VSX', mode: 'workflow', startedAt: now - 26 * H, endedAt: now - 26 * H + 9 * 60000, outcome: 'blocked', result: 'The Open VSX token is missing. Add it as `OVSX_PAT`, then resume.', files: [], cost: { accounts: [], tokens: { read: 41000, cached: 30000, written: 1200 }, durationMs: 9 * 60000 }, packages: [] },
  { id: 'h3', goal: 'Why does the weekly bar look lower than on claude.ai?', mode: 'direct', startedAt: now - 30 * H, endedAt: now - 30 * H + 60000, outcome: 'answered', result: 'The panel showed **workspace** totals before, which is why it looked lower.', files: [], cost: { accounts: [{ account: 'Claude', label: 'Claude Sonnet', deltas: [{ label: 'Current session', delta: 1, reset: false }] }], tokens: { read: 9000, cached: 6000, written: 500 }, durationMs: 60000 }, packages: [] },
  { id: 'h4', goal: 'Rename every "profile" to "model" across the extension, the settings schema and the README, keeping the old setting keys working for one release', mode: 'workflow', startedAt: now - 3 * 24 * H, endedAt: now - 3 * 24 * H + 22 * 60000, outcome: 'stopped', result: '', files: hf.slice(0, 2), cost: { accounts: [{ account: 'Codex', label: 'Codex', deltas: [{ label: 'Current session', delta: 4, reset: false }] }], tokens: null, durationMs: 22 * 60000 }, packages: [{ goal: 'Rename in source', by: 'codex', status: 'work' }] },
  { id: 'h5', goal: 'Add a CHANGELOG entry', mode: 'workflow', startedAt: now - 6 * 24 * H, endedAt: now - 6 * 24 * H + 120000, outcome: 'closed', result: '', files: [], cost: null, packages: [] }];
const withCost = { ...report, cost: COST };
const harness = theme => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root{${Object.entries(THEMES[theme].vars).map(([k, v]) => `--vscode-${k}:${v}`).join(';')};--vscode-font-family:-apple-system,"Segoe UI",Inter,"Helvetica Neue",Arial,sans-serif;--vscode-editor-font-family:"SF Mono",Menlo,"DejaVu Sans Mono",monospace}
html,body{background:${THEMES[theme].bg}}</style><link rel="stylesheet" href="panel.css"></head><body>
${fs.readFileSync(path.join(media, 'panel.html'), 'utf8').split('<body>')[1].split('<script')[0]}
<script>window.acquireVsCodeApi=()=>({postMessage:m=>{window.__sent=(window.__sent||[]).concat(m)},getState:()=>window.__ui||null,setState:()=>{}});</script>
<script src="team.js"></script><script src="panel.js"></script></body></html>`;

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox', '--no-zygote', '--disable-gpu', '--use-gl=angle', '--use-angle=swiftshader'] } : {});
  const shots = [];
  for (const theme of ['dark', 'light']) {
    const file = path.join(media, '.preview-' + theme + '.html');
    fs.writeFileSync(file, harness(theme));
    for (const [name, setup] of Object.entries({
      session: { tab: 'session', state, entries },
      usage: { tab: 'usage', state, entries },
      team: { tab: 'team', state, entries },
      'team-form': { tab: 'team', state, entries, after: () => { document.querySelector('[data-addmodel]').click(); } },
      report: { tab: 'session', state: { ...state, running: false, undo: { available: true, entryId: 'r1', count: 10 }, job: { ...state.job, finished: true } }, entries: [entries[0], withCost, { kind: 'changes', id: 'c1', undone: true, files: report.files.slice(0, 3) }, { kind: 'cost', cost: { ...COST, accounts: COST.accounts.slice(1) } }] },
      history: { tab: 'history', state: { ...state, running: false, historyCount: 5 }, entries: [], history: HISTORY },
      'history-detail': { tab: 'history', state: { ...state, running: false, historyCount: 5 }, entries: [], history: HISTORY, after: () => { document.querySelector('[data-hopen]').click(); } },
      'history-empty': { tab: 'history', state: { ...state, running: false, historyCount: 0 }, entries: [], history: [] },
      empty: { tab: 'session', state: { ...state, running: false, job: null, stats: {}, accounts: { ...state.accounts, codex: { installed: true, connected: false, detail: 'Sign in required', windows: [] }, claude: { ...state.accounts.claude, installed: false, connected: false, windows: [] } } }, entries: [] },
      approve: { tab: 'session', state: { ...state, running: false, canResume: false, job: { ...state.job, status: 'Plan ready for your approval · 3 packages', next: 'Approve the plan to start building, or describe what to change.',
        awaitingApproval: true, workflow: { phase: 'approve', packages: [
          { index: 0, goal: 'Parse plan windows from each CLI', files: 'src/usage.js, test/usage.test.js', check: 'npm test passes with the new fixtures', status: 'work', failures: 0 },
          { index: 1, goal: 'Account cards with reset countdowns', files: 'media/panel.js, media/panel.css', check: 'Screenshot shows every account with its reset time', status: 'work', failures: 0 },
          { index: 2, goal: 'Route around full per-model windows', files: 'src/router.js', check: 'Router tests cover the Opus-only window', status: 'work', failures: 0 }] } } },
        entries: [entries[0], { kind: 'plan', text: 'Parse first, then the cards, then **routing** so workers avoid the lead account.', packages: [
          { goal: 'Parse plan windows from each CLI' }, { goal: 'Account cards with reset countdowns' }, { goal: 'Route around full per-model windows' }] }] },
      chat: { tab: 'session', mode: 'direct', state: { ...state, running: false, job: { ...state.job, mode: 'direct', finished: true } }, entries: [
        { kind: 'user', text: 'Why does the weekly bar look lower than on claude.ai?', mode: 'direct' },
        { kind: 'route', profile: 'sonnet', phase: 'direct', text: 'first choice for supervisor · continues its own session (cached context)' },
        { kind: 'agent', profile: 'sonnet', text: 'It reads the same window. The panel showed **workspace** totals before, which is why it looked lower.\n\nCheck it with:\n```sh\nclaude auth status --json\n```\n- Current session resets every 5 hours\n- Weekly resets on your plan day' }] }
    })) {
      if (theme === 'light' && !['session', 'usage', 'report', 'approve', 'team', 'team-form', 'history', 'history-detail'].includes(name)) continue;
      const page = await browser.newPage({ viewport: { width: 340, height: 860 }, deviceScaleFactor: 2 });
      await page.addInitScript(ui => { window.__ui = ui; }, { tab: setup.tab, mode: setup.mode || 'workflow', preference: 'auto' });
      await page.goto('file://' + file);
      await page.evaluate(({ s, e, h }) => { window.postMessage({ type: 'log', entries: e }, '*'); window.postMessage({ type: 'state', state: s }, '*'); if (h) window.postMessage({ type: 'history', items: h }, '*'); }, { s: setup.state, e: setup.entries, h: setup.history });
      await page.waitForTimeout(700);
      if (name === 'session') { await page.click('.pk[data-i="0"] .pk-head'); await page.waitForTimeout(100); }
      if (setup.after) { await page.evaluate(setup.after); await page.waitForTimeout(200); }
      const target = path.join(out, theme + '-' + name + '.png');
      await page.screenshot({ path: target });
      shots.push(target);
      await page.close();
    }
    fs.unlinkSync(file);
  }
  await browser.close();
  console.log(shots.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
