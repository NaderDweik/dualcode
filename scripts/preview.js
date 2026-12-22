// Dev-only: renders media/panel.* with mock data in headless Chromium and saves screenshots.
// Usage: node scripts/preview.js <outDir>
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PW_MODULE || 'playwright');

const media = require('./panel-harness').media;
const { catalog, parseCodex, CLAUDE } = require('../src/models');
const { DEFAULT_PLAYBOOK, SAFETY } = require('../src/playbook');
const out = process.argv[2] || path.join(__dirname, '..', '.preview');
fs.mkdirSync(out, { recursive: true });

const { THEMES, harness } = require('./panel-harness');

const H = 36e5, now = Date.now();
const at = ms => new Date(now + ms).toISOString();
const state = {
  ext: { overhead: { files: [
    { name: 'CLAUDE.md', tokens: 2480 }, { name: 'AGENTS.md', tokens: 920 },
    { name: 'GEMINI.md', tokens: 380 }, { name: '~/.claude/CLAUDE.md', tokens: 184 }, { name: '~/.codex/AGENTS.md', tokens: 240 }
  ], project: 2, codex: 3 } },
  cwd: '/Users/you/projects/dualcode', folder: 'dualcode', trusted: true, activeFile: 'src/usage.js', running: true, busyElsewhere: false, now,
  profiles: [
    { id: 'opus', label: 'Claude Opus', cli: 'claude', model: 'opus', account: 'claude', enabled: true },
    { id: 'sonnet', label: 'Claude Sonnet', cli: 'claude', model: 'sonnet', account: 'claude', enabled: true },
    { id: 'haiku', label: 'Claude Haiku', cli: 'claude', model: 'haiku', account: 'claude', enabled: true },
    { id: 'codex', label: 'Codex', cli: 'codex', model: '', account: 'codex', enabled: true },
    { id: 'codex-sol', label: 'GPT-6.1 Terra', cli: 'codex', model: 'gpt-6.1-terra', effort: 'high', account: 'codex', enabled: true },
    { id: 'gemini', label: 'Gemini', cli: 'gemini', model: '', account: 'gemini', enabled: true }],
  chains: { lead: ['opus', 'codex'], supervisor: ['sonnet', 'codex'], worker: ['haiku', 'codex-sol', 'codex', 'gemini'], reviewer: ['sonnet', 'codex'] },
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
  problems: [], clis: [{ id: 'claude', label: 'Claude Code', installed: true, multi: true }, { id: 'codex', label: 'Codex', installed: true, multi: true }, { id: 'gemini', label: 'Gemini CLI', installed: true, multi: true }, { id: 'cursor', label: 'Cursor Agent', installed: true }, { id: 'opencode', label: 'OpenCode', installed: false }, { id: 'copilot', label: 'Copilot CLI', installed: false, multi: true }, { id: 'qwen', label: 'Qwen Code', installed: false }, { id: 'aider', label: 'Aider', installed: false }, { id: 'ollama', label: 'Ollama', installed: true, local: true }, { id: 'lmstudio', label: 'LM Studio', installed: true, local: true }]
};
// SHOWCASE=1: Antigravity (Google's current CLI) in Gemini's seat, every account healthy, for marketing images (scripts/showcase.js).
if (process.env.SHOWCASE) {
  const ag = JSON.parse(JSON.stringify({ profiles: state.profiles, chains: state.chains }).replace(/"gemini"/g, '"antigravity"').replace(/"Gemini"/g, '"Antigravity"'));
  Object.assign(state, ag);
  delete state.accounts.gemini;
  state.accounts.antigravity = { connected: true, installed: true, compatible: true, plan: 'AI Pro', detail: 'Subscription', observedAt: at(-2 * 60000), windows: [] };
}
state.ext = { ...state.ext, eco: { dial: 'balanced', savings: { base: 41000, baseTasks: 4 }, runs: [{ at: now - 2 * H - 1000, dial: 'eco', per: 26000 }] } };
const PRESETS = [{ id: 'fast', name: 'Fast and cheap', note: 'Lightest models first, low effort.' }, { id: 'best', name: 'Best quality', note: 'Strongest models first, high effort.' },
  { id: 'codex-leads', name: 'Codex leads', note: 'Codex plans and decides; the rest keep their roles.' }, { id: 'claude-only', name: 'Claude only', note: 'Every role uses Claude models.' }, { id: 'u-release', name: 'Release crew', note: '', user: true }];
state.ext.team = { presets: PRESETS, current: '', next: '', project: { exists: false, same: false } };
state.ext.memory = { exists: true, file: '.dualcode/memory.md', facts: ['Run tests with `npm test`; lint with `npm run check`.', 'Panel code is plain CommonJS with no dependencies.', 'Previews: scripts/preview.js needs PW_MODULE and a memory cap.', 'Never edit package.json version; the lead bumps it.'] };
state.ext.recipes = [{ id: 'bug-fix', name: 'Bug fix with regression test', description: 'Find the root cause, fix it, and lock it in with a test.', mode: 'workflow', team: 'Fast and cheap', inputs: ['bug'], added: true },
  { id: 'new-api-endpoint', name: 'New API endpoint', description: 'Add an endpoint with validation, tests and docs.', mode: 'workflow', team: '', inputs: ['endpoint', 'behavior'], builtin: true },
  { id: 'release-notes', name: 'Release notes', description: 'Write release notes from the git history.', mode: 'direct', team: '', inputs: ['since'], builtin: true }];
const MENTIONS = [{ kind: 'selection', label: 'selection', detail: 'src/usage.js · 12 lines', insert: '@selection ' }, { kind: 'changes', label: 'changes', detail: 'git diff of your edits', insert: '@changes ' },
  { kind: 'file', label: 'src/engine.js', detail: '', insert: '@src/engine.js ' }, { kind: 'file', label: 'test/engine.test.js', detail: '', insert: '@test/engine.test.js ' },
  { kind: 'folder', label: 'src/features/', detail: 'folder', insert: '@src/features/' }, { kind: 'symbol', label: 'launchTask', detail: 'src/engine.js:451', insert: '@src/engine.js:451 ' }];
state.efforts = { lead: { opus: 'xhigh' }, worker: { 'codex-sol': 'high' } };
state.playbook = DEFAULT_PLAYBOOK;
state.safety = SAFETY;
state.customRoles = [];
state.profiles[1].effort = 'xhigh';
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
report.t = now - 2 * H;
const ship = { ...report, text: 'Fixed the usage totals after a refresh. Parser and routing tests pass.', files: report.files.slice(0, 2),
  firstLook: 'Usage tab', deferred: [], issue: { number: '123', title: 'Usage resets on refresh' } };
ship.shipping = { draft: true, message: require('../src/shipping').commitMessage({
  goal: 'Fix usage totals after a refresh', workflow: { packages: [{ goal: 'Keep the last complete plan window' }, { goal: 'Route using the refreshed totals' }] }
}, ship.files) };
const shipPreview = { tab: 'session', width: 300, state: { ...state, running: false, job: { ...state.job, finished: true } }, entries: [ship] };
const COST = { accounts: [{ account: 'Claude', label: 'Claude Opus', deltas: [{ label: 'Current session', delta: 6, reset: false }, { label: 'Weekly · All models', delta: 1, reset: false }, { label: 'Weekly · Opus only', delta: 3, reset: false }] },
  { account: 'Codex', label: 'Codex', deltas: [{ label: 'Current session', delta: 2, reset: false }] }], tokens: { read: 182000, cached: 165600, written: 6400 }, durationMs: 4 * 60000 };

const TK = { caps: { claude: 10 }, accounts: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }], budget: [{ name: 'Claude', used: 6, cap: 10 }],
  forecast: [
    { id: 'claude', name: 'Claude', windows: [{ label: 'Current session', pct: 34, state: 'full', at: now + 1.6 * H, points: Array.from({ length: 24 }, (_, i) => [now - (24 - i) * 5 * 60000, 14 + i * 0.9 + (i % 3)]) },
      { label: 'Weekly · All models', pct: 12, state: 'safe', points: Array.from({ length: 20 }, (_, i) => [now - (20 - i) * 6 * 60000, 10 + i * 0.1]) }] },
    { id: 'codex', name: 'Codex', windows: [{ label: 'Current session', pct: 61, state: 'none', points: [] }] }],
  score: { rows: [{ id: 'codex-sol', label: 'GPT-6.1 Terra', n: 14, pass: 93, retries: 0.1, minutes: 3.2, tokens: 48200 }, { id: 'haiku', label: 'Claude Haiku', n: 9, pass: 56, retries: 0.8, minutes: 2.1, tokens: 22400 }, { id: 'gemini', label: 'Gemini', n: 2, pass: 100, retries: 0, minutes: 4.5, tokens: 61000 }],
    suggestions: [{ id: 'codex-sol', kind: 'code', n: 14, pct: 93, text: 'GPT-6.1 Terra passes 93% of code packages first try (14). Make it first worker?' }] } };
const BD = { fresh: 4200, cacheRead: 165600, cacheWrite: 12100, output: 6400, hit: 0.91, steps: 9, top: [{ label: 'Plan · Claude Opus', tokens: 41000 }, { label: 'Build 2 · GPT-6.1 Terra', tokens: 38500 }, { label: 'Review 2 · Claude Sonnet', tokens: 22100 }] };
state.ext = { ...state.ext, tokens: TK };
const hf = [{ path: 'src/usage.js', status: 'modified' }, { path: 'media/panel.css', status: 'modified' }, { path: 'media/panel.js', status: 'modified' }, { path: 'test/usage.test.js', status: 'added' }, { path: 'docs/old-notes.md', status: 'deleted' }];
const HISTORY = [
  { id: 'h1', goal: 'Redesign the usage panel so it matches the plan page, and route workers away from the lead account above 80%.', mode: 'workflow', startedAt: now - 2 * H - 4 * 60000, endedAt: now - 2 * H, outcome: 'done',
    result: report.text + '\n- Parser handles both CLIs\n- Router skips full windows', firstLook: 'The usage tab.', deferred: ['Publish the VSIX'], files: hf, cost: COST,
    packages: [{ goal: 'Parse plan windows from each CLI', by: 'haiku', status: 'done' }, { goal: 'Account cards with reset countdowns', by: 'codex', status: 'done' }, { goal: 'Route around full per-model windows', by: 'haiku', status: 'done' }] },
  { id: 'h2', goal: 'Publish version 0.6.0 to Open VSX', mode: 'workflow', startedAt: now - 26 * H, endedAt: now - 26 * H + 9 * 60000, outcome: 'blocked', result: 'The Open VSX token is missing. Add it as `OVSX_PAT`, then resume.', files: [], cost: { accounts: [], tokens: { read: 41000, cached: 30000, written: 1200 }, durationMs: 9 * 60000 }, packages: [] },
  { id: 'h3', goal: 'Why does the weekly bar look lower than on claude.ai?', mode: 'direct', startedAt: now - 30 * H, endedAt: now - 30 * H + 60000, outcome: 'answered', result: 'The panel showed **workspace** totals before, which is why it looked lower.', files: [], cost: { accounts: [{ account: 'Claude', label: 'Claude Sonnet', deltas: [{ label: 'Current session', delta: 1, reset: false }] }], tokens: { read: 9000, cached: 6000, written: 500 }, durationMs: 60000 }, packages: [] },
  { id: 'h4', goal: 'Rename every "profile" to "model" across the extension, the settings schema and the README, keeping the old setting keys working for one release', mode: 'workflow', startedAt: now - 3 * 24 * H, endedAt: now - 3 * 24 * H + 22 * 60000, outcome: 'stopped', result: '', files: hf.slice(0, 2), cost: { accounts: [{ account: 'Codex', label: 'Codex', deltas: [{ label: 'Current session', delta: 4, reset: false }] }], tokens: null, durationMs: 22 * 60000 }, packages: [{ goal: 'Rename in source', by: 'codex', status: 'work' }] },
  { id: 'h5', goal: 'Add a CHANGELOG entry', mode: 'workflow', startedAt: now - 6 * 24 * H, endedAt: now - 6 * 24 * H + 120000, outcome: 'closed', result: '', files: [], cost: null, packages: [] }];
const dlPk = state.job.workflow.packages.map((p, i) => ({ ...p, running: i === 1, by: i === 1 ? '' : p.by, verified: i === 0 }));
dlPk[1].status = 'work';
const dlExt = { lead: { profile: 'opus', phase: 'plan', at: now - 9e4 }, editColors: true, hasEdits: true, pk: {
  0: { work: { profile: 'haiku', at: now - 8e4 }, review: { profile: 'sonnet', at: now - 7e4 }, run: null }, 1: { work: { profile: 'codex-sol', at: now - 6e4 }, run: 'work' },
  2: { work: { profile: 'codex', at: now - 5e4 }, review: { profile: 'gemini', at: now - 4e4 }, run: null } } };
const mapState = { ...state, ext: { ...state.ext, delight: dlExt }, job: { ...state.job, workflow: { ...state.job.workflow, packages: dlPk } } };
const doneState = { ...state, running: false, undo: { available: false }, ext: { ...state.ext, delight: { ...dlExt, pk: {} } }, job: { ...state.job, finished: true, status: 'Done', workflow: { ...state.job.workflow, phase: 'done', packages: state.job.workflow.packages.map(p => ({ ...p, status: 'done', verified: true, running: false, by: p.by || 'codex' })) } } };
const replayPlan = { type: 'replayData', id: 'h1', goal: state.job.goal, total: 30000, steps: entries.slice(0, 9).map((e, i) => ({ at: i * 3000, entry: e })) };
const codexModels = JSON.stringify({ models: require('../test/fixtures/codex-models.json').models });
const CATS = {};
const pickForm = (...args) => `(${(cli, model, effort) => {
  document.querySelector('[data-addmodel]').click();
  const set = (name, v) => { const el = document.querySelector('#mform [name="' + name + '"]'); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
  set('cli', cli); if (model) set('msel', model); if (effort) set('effort', effort);
}})(...${JSON.stringify(args)})`;
const withCost = { ...report, cost: COST };
const customState = { ...state,
  customRoles: [
    { id: 'security-reviewer', name: 'Security reviewer', does: 'Looks for injection, unsafe input handling, leaked secrets and risky dependencies.', kind: 'check', chain: ['opus'] },
    { id: 'docs-writer', name: 'Docs writer', does: 'Writes and updates README, CHANGELOG and code comments from the diff.', kind: 'build', chain: ['sonnet', 'codex-sol'] }],
  chains: { ...state.chains, 'custom:security-reviewer': ['opus'], 'custom:docs-writer': ['sonnet', 'codex-sol'] },
  efforts: { ...state.efforts, 'custom:security-reviewer': { opus: 'high' }, 'custom:docs-writer': { 'codex-sol': 'medium' } } };
const DUEL = { a: { profile: 'sonnet', label: 'Claude Sonnet' }, b: { profile: 'codex-sol', label: 'GPT-6.3-Astra' } };
const duelState = { ...state, ext: { ...state.ext, duel: { armed: true, packages: { 2: { on: true, info: DUEL, result: { ...DUEL, winner: 'B', why: 'Same router fix in half the lines, and it kept the Opus-only test.',
  sides: [{ profile: 'sonnet', label: 'Claude Sonnet', files: 3, add: 48, del: 12, check: 'failed' }, { profile: 'codex-sol', label: 'GPT-6.3-Astra', files: 2, add: 21, del: 9, check: 'passed' }] } } } } } };
const queueState = { ...state, running: false, ext: { ...state.ext, queue: { running: true, paused: false, waitUntil: now + 2.5 * H, current: 'q2', items: [
  { id: 'q1', goal: 'Add a dark-mode toggle to the settings page', status: 'done', historyId: 'h1' },
  { id: 'q2', goal: 'Migrate the usage probe to the new plan API and keep the old fields for one release', status: 'running' },
  { id: 'q3', goal: 'Write tests for the router edge cases', status: 'queued' },
  { id: 'q4', goal: 'Update the README screenshots', status: 'queued', duel: true }] } } };
const wf = state.job.workflow.packages;
const checkState = { ...customState, job: { ...state.job, status: 'Building · 1 of 4 packages verified', workflow: { ...state.job.workflow, packages: wf.map((p, i) => i === 0
  ? { ...p, role: '', notes: [{ id: 'security-reviewer', name: 'Security reviewer', evidence: 'No injection paths; the parser only reads plan fields and nothing reaches a shell.' }] }
  : i === 3 ? { ...p, role: 'docs-writer', goal: 'Document the new windows in the README' } : p) } } };
const checkEntries = [entries[0], entries[1], entries[2], entries[3], entries[5],
  { kind: 'route', profile: 'opus', role: 'reviewer', custom: 'security-reviewer', phase: 'review', index: 0, text: 'first choice for Security reviewer · 34% of Current session · high effort' },
  { kind: 'step', profile: 'opus', phase: 'review', index: 0, text: 'Security reviewer · Verified: No injection paths; the parser only reads plan fields and nothing reaches a shell.' },
  { kind: 'route', profile: 'sonnet', role: 'worker', custom: 'docs-writer', phase: 'work', index: 3, text: 'first choice for Docs writer · 3% of Weekly · Sonnet only' },
  { kind: 'warn', profile: 'opus', phase: 'review', index: 2, text: 'Security reviewer · Review found problems: the report path is joined from model output without a check.' }];

// Review-before-apply and timeline scenes (features #23 #24).
const T0 = now - 40 * 60000;
const pt = (i, phase, profile, label, n, changed) => ({ id: 'p' + i, at: T0 + i * 4 * 60000, phase, index: phase === 'plan' || phase === 'final' ? null : 0, profile, label, n, changed: changed || [] });
const TL = [pt(0, 'plan', 'opus', 'Plan', 0), pt(1, 'work', 'haiku', 'Build · Parse plan windows from each CLI', 3, ['src/usage.js', 'test/usage.test.js', 'src/models.js']), pt(2, 'review', 'sonnet', 'Review · Parse plan windows from each CLI', 0),
  pt(3, 'work', 'codex', 'Build · Account cards with reset countdowns', 2, ['media/panel.js', 'media/panel.css']), pt(4, 'review', 'sonnet', 'Review · Account cards with reset countdowns', 0), pt(5, 'final', 'opus', 'Final pass', 0)];
const hunkA = { header: '@@ -41,7 +41,9 @@ function parseWindows(raw) {', state: 'pending', more: 0, lines: [' const out = [];', ' for (const w of raw.windows || []) {', "-  out.push({ id: w.id, used: w.used });", "+  const used = Number(w.usedPercent ?? w.used);", '+  if (!Number.isFinite(used)) continue;', "+  out.push({ id: w.id, usedPercent: used, resetsAt: w.resetsAt });", ' }', ' return out;', ' }'] };
const hunkB = { header: '@@ -88,4 +90,4 @@ module.exports = {', state: 'pending', more: 0, lines: [' module.exports = {', '-  parseWindows, probe', '+  parseWindows, parseCodex, probe', ' };'] };
const rvData = { index: 0, v: 1, files: [{ path: 'src/usage.js', status: 'modified', add: 4, del: 2, hunks: [hunkA, hunkB] }, { path: 'test/usage.test.js', status: 'added', add: 3, del: 0, hunks: [{ header: '@@ -0,0 +1,3 @@', state: 'accepted', more: 0, lines: ["+test('parses usedPercent', () => {", '+  assert.equal(parseWindows({ windows: [{ id: "a", usedPercent: 3 }] })[0].usedPercent, 3);', '+});'] }] }] };
const rvItem = { index: 0, v: 1, pending: true, add: 12, del: 3, conflicts: 0, files: [{ path: 'src/usage.js', status: 'modified', add: 9, del: 3, hunks: ['pending', 'pending'] }, { path: 'test/usage.test.js', status: 'added', add: 3, del: 0, hunks: ['accepted'] }] };
const reviewState = { ...state, running: false, canResume: true, ext: { ...state.ext, review: { holding: true, items: [rvItem, { ...rvItem, index: 1, add: 5, del: 1, files: [rvItem.files[0]] }] }, timeline: { task: 'h1', current: TL, tasks: { h1: TL } } },
  job: { ...state.job, status: 'Waiting for your review', workflow: { ...state.job.workflow, phase: 'work', packages: state.job.workflow.packages.map((k, i) => ({ ...k, running: false, status: i < 2 ? 'done' : k.status })) } } };
const timelineState = { ...state, running: false, ext: { ...state.ext, timeline: { task: 'h1', current: TL, tasks: { h1: TL } } } };

const runState = { ...state, running: false, job: null, ext: { ...state.ext, tokens: { accounts: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }], caps: { claude: 20 } }, duel: { armed: true }, queue: { items: [], running: false, paused: false } } };
(async () => {
  const run = async () => codexModels;
  const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dc-codex-'));
  fs.writeFileSync(path.join(home, 'config.toml'), 'model = "gpt-6.2-astra"\nmodel_reasoning_effort = "medium"\n[profiles.x]\nmodel = "nope"\n');
  for (const cli of ['claude', 'codex']) CATS[cli] = await catalog(cli, { run, configDir: home });
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox', '--no-zygote', '--disable-gpu', '--use-gl=angle', '--use-angle=swiftshader'] } : {});
  const shots = [];
  for (const theme of ['dark', 'light']) {
    const file = path.join(media, '.preview-' + theme + '.html');
    fs.writeFileSync(file, harness(theme));
    for (const [name, setup] of Object.entries(Object.fromEntries(Object.entries({
      session: { tab: 'session', state, entries },
      'stage': { tab: 'session', state: { ...state, running: false, job: null }, entries: [], width: 300 },
      'stage-wide': { tab: 'session', state: { ...state, running: false, job: null }, entries: [], width: 900 },
      'stage-chat': { tab: 'session', mode: 'direct', state: { ...state, running: false, job: null }, entries: [], width: 300 },
      'stage-more': { tab: 'session', state: { ...state, running: false, job: null }, entries: [], width: 300, after: () => { document.querySelector('.sc.more').click(); } },
      'stage-more-wide': { tab: 'session', state: { ...state, running: false, job: null }, entries: [], width: 900, after: () => { document.querySelector('.sc.more').click(); } },
      'stage-first-run': { tab: 'session', state: { ...state, running: false, job: null, accounts: { claude: { installed: true, connected: false, windows: [] }, codex: { installed: false, windows: [] }, gemini: state.accounts.gemini } }, entries: [], width: 300 },
      'run-open': { tab: 'session', state: runState, entries: [], width: 300, after: () => { document.getElementById('run-chip').click(); } },
      'run-open-wide': { tab: 'session', state: runState, entries: [], width: 900, after: () => { document.getElementById('run-chip').click(); } },
      'run-team-wide': { tab: 'session', state: runState, entries: [], width: 900, after: () => { document.getElementById('run-chip').click(); document.querySelector('.tm-chip').click(); } },
      'working-wide': { tab: 'session', state, entries, width: 900 },
      'team-wide': { tab: 'team', state, entries, width: 900 },
      'usage-wide': { tab: 'usage', state, entries, width: 900 },
      session: { tab: 'session', state, entries },
      'shipping': shipPreview,
      'draft-pr': { ...shipPreview, after: () => document.querySelector('[data-dc="draftPR"]').click() },
      guard: { tab: 'session', state: { ...state, ext: { ...state.ext, guard: { enabled: true, allow: ['git push origin main', 'npm publish --dry-run'], pending: { id: 'g1', command: 'git push --force origin main', why: 'Publishes commits with git push (force)', profile: 'haiku' } } } }, entries, scroll: '.gd-card' },
      'guard-narrow': { tab: 'session', width: 300, state: { ...state, ext: { ...state.ext, guard: { enabled: true, allow: ['git push origin main', 'npm publish --dry-run'], pending: { id: 'g1', command: 'git push --force origin main', why: 'Publishes commits with git push (force)', profile: 'haiku' } } } }, entries, scroll: '.gd-card' },
      'guard-team': { tab: 'team', state: { ...state, ext: { ...state.ext, guard: { ...{ enabled: true, allow: ['git push origin main', 'npm publish --dry-run'], pending: { id: 'g1', command: 'git push --force origin main', why: 'Publishes commits with git push (force)', profile: 'haiku' } }, pending: null }, background: { running: false, on: true } } }, entries, after: () => { document.querySelector('.gd-team').scrollIntoView({ behavior: 'instant', block: 'start' }); } },
      background: { tab: 'session', state: { ...state, ext: { ...state.ext, background: { running: true, since: now - 12 * 60000, heartbeat: now, on: true } } }, entries, after: () => { document.getElementById('scroll').scrollTop = 0; } },
      'tools': { tab: 'team', width: 300, state: { ...state, ext: { tools: [
        { name: 'project-docs', roles: ['lead', 'worker'] }, { name: 'browser', roles: ['worker'] }
      ] } }, entries, scroll: '.mcp-tools' },
      review: { tab: 'session', state: reviewState, entries, width: 360, data: rvData, after: () => { document.querySelector('.pk[data-i="0"] .pk-head').click(); document.querySelector('.pk[data-i="0"] .rv').scrollIntoView({ block: 'start' }); } },
      'review-narrow': { tab: 'session', state: reviewState, entries, width: 300, data: rvData, after: () => { document.querySelector('.pk[data-i="0"] .pk-head').click(); document.querySelector('.pk[data-i="0"] .rv').scrollIntoView({ block: 'start' }); } },
      timeline: { tab: 'session', state: timelineState, entries, after: () => { document.querySelector('.tl-dot[data-id="p3"]').click(); document.getElementById('scroll').scrollTop = 0; } },
      usage: { tab: 'usage', state, entries },
      'usage-other': { tab: 'usage', state: { ...state, running: false }, entries, after: () => { document.querySelector('[data-addother]').click(); document.getElementById('acct-add').scrollIntoView({ block: 'start', behavior: 'instant' }); } },
      'usage-custom': { tab: 'usage', state: { ...state, running: false }, entries, after: () => { document.querySelector('[data-addother]').click(); document.querySelector('[data-addcustom]').click(); const s = document.getElementById('scroll'); s.scrollTop = document.getElementById('acct-add').offsetTop - 120; } },
      'usage-two': { tab: 'usage', state: { ...state, running: false, profiles: state.profiles.concat({ id: 'opus-2', label: 'Claude Opus · 2', cli: 'claude', model: 'opus', account: 'claude:/Users/you/.claude-2', configDir: '~/.claude-2', enabled: true }),
        accounts: { ...state.accounts, 'claude:/Users/you/.claude-2': { connected: false, installed: true, windows: [] } } }, entries, after: () => { const s = document.getElementById('scroll'); s.scrollTop = document.getElementById('acct-add').offsetTop - 260; } },
      'drop': { tab: 'session', state: { ...state, running: false, job: null }, entries: [], width: 300, after: () => { document.getElementById('prompt').closest('.field').classList.add('dc-drop'); } },
      'drop-chips': { tab: 'session', state: { ...state, running: false, job: null }, entries: [], width: 300, after: () => { window.dispatchEvent(new MessageEvent('message', { data: { type: 'drop:insert', items: [{ token: '@nibnee-site/src/pages/index.astro', label: 'index.astro', title: 'nibnee-site/src/pages/index.astro' }, { token: '@src/components/', label: 'components/' }, { token: '`/home/me/.claude/CLAUDE.md`', label: 'CLAUDE.md' }] } })); document.getElementById('prompt').value = 'Make the hero section match these'; } },
      'kit-mention': { tab: 'session', state: { ...state, running: false, job: null }, entries: [], width: 300, after: async M => {
        const t = document.getElementById('prompt'); t.focus(); t.value = 'Review @eng'; t.setSelectionRange(11, 11); t.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 150)); window.postMessage({ type: 'mention:results', id: 1, items: M }, '*'); await new Promise(r => setTimeout(r, 100)); } },
      'kit-team-menu': { tab: 'session', state: { ...state, running: false, job: null }, entries: [], width: 300, after: () => { document.querySelector('.tm-chip').click(); } },
      'kit-team-chip': { tab: 'session', state: { ...state, running: false, job: null, ext: { ...state.ext, team: { ...state.ext.team, next: 'Fast and cheap' } } }, entries: [], width: 300 },
      'kit-memory': { tab: 'team', state, entries, scroll: '.kit-card', after: () => { document.querySelector('[data-dc="mem-edit"][data-i="1"]').click(); } },
      'kit-recipe': { tab: 'session', state: { ...state, running: false, job: null, stats: {} }, entries: [], after: () => { document.querySelector('[data-dc="rcp-open"][data-id="new-api-endpoint"]').click(); const a = document.querySelector('[data-rcp-in="endpoint"]'); a.value = 'GET /users/:id/orders'; a.dispatchEvent(new Event('input', { bubbles: true })); } },
      overhead: { tab: 'usage', state, entries, width: 300, after: () => { document.querySelector('.overhead').scrollIntoView({ behavior: 'instant', block: 'end' }); } },
      team: { tab: 'team', state, entries },
      'team-form': { tab: 'team', state, entries, after: () => { document.querySelector('[data-addmodel]').click(); } },
      'team-picker': { tab: 'team', state, entries, scroll: '#mform', after: pickForm('codex', 'gpt-6.3-astra', 'xhigh') },
      'team-picker-default': { tab: 'team', state, entries, scroll: '#mform', after: pickForm('codex') },
      'team-picker-narrow': { tab: 'team', state, entries, width: 300, scroll: '#mform', after: pickForm('codex', 'gpt-6.2-astra', 'high') },
      roles: { tab: 'team', state: customState, entries, after: () => { document.querySelector('.roles').scrollIntoView({ block: 'start' }); } },
      'roles-pool': { tab: 'team', state, entries, scroll: '[data-menu="worker"]', after: () => { document.querySelector('[data-menu="worker"]').click(); } },
      'roles-pool-narrow': { tab: 'team', state, entries, width: 300, scroll: '[data-menu="reviewer"]', after: () => { document.querySelector('[data-menu="reviewer"]').click(); } },
      'roles-popover': { tab: 'team', state, entries, scroll: '[data-menu="worker"]', after: () => { document.querySelector('.chip[data-role="worker"][data-id="codex-sol"]').click(); } },
      'roles-popover-narrow': { tab: 'team', state, entries, width: 300, scroll: '[data-menu="worker"]', after: () => { document.querySelector('.chip[data-role="lead"][data-id="opus"]').click(); } },
      'roles-new': { tab: 'team', state, entries, scroll: '#rform', after: () => { document.querySelector('[data-newrole]').click(); const f = document.getElementById('rform'); f.name.value = 'Security reviewer'; f.does.value = 'Looks for injection, unsafe input handling and leaked secrets.'; f.kind.value = 'check'; f.kind.dispatchEvent(new Event('change', { bubbles: true })); } },
      'roles-new-narrow': { tab: 'team', state, entries, width: 300, scroll: '#rform', after: () => { document.querySelector('[data-newrole]').click(); } },
      'roles-more': { tab: 'team', state: customState, entries, scroll: '[data-rmore]', after: () => { document.querySelector('[data-rmore]').click(); } },
      'roles-delete': { tab: 'team', state: customState, entries, scroll: '.role > .confirm', after: () => { document.querySelector('[data-rmore]').click(); document.querySelector('[data-rdel]').click(); } },
      playbook: { tab: 'team', state, entries, scroll: '.rules li.fixed', after: () => { document.querySelector('.rules li.fixed').scrollIntoView({ block: 'center' }); } },
      'playbook-edit': { tab: 'team', state, entries, scroll: '#pform', after: () => { document.querySelector('[data-rule="2"]').click(); } },
      'playbook-narrow': { tab: 'team', state, entries, width: 300, scroll: '#pform', after: () => { document.querySelector('[data-addrule]').click(); } },
      'playbook-reset': { tab: 'team', state, entries, scroll: '.confirm', after: () => { document.querySelector('[data-resetrules]').click(); } },
      'session-checks': { tab: 'session', state: checkState, entries: checkEntries, after: () => { document.querySelector('.pk[data-i="0"] .pk-head').click(); document.querySelector('.pk[data-i="3"] .pk-head').click(); } },
      'duel-package': { tab: 'session', state: duelState, entries, after: () => { document.querySelector('.pk[data-i="2"] .pk-head').click(); document.querySelector('.bo-t').scrollIntoView({ block: 'end' }); } },
      'duel-package-narrow': { tab: 'session', width: 300, state: duelState, entries, after: () => { document.querySelector('.pk[data-i="2"] .pk-head').click(); document.querySelector('.bo-t').scrollIntoView({ block: 'end' }); } },
      queue: { tab: 'session', state: queueState, entries, after: () => { document.getElementById('scroll').scrollTop = 0; } },
      'queue-narrow': { tab: 'session', width: 300, state: queueState, entries, after: () => { document.getElementById('scroll').scrollTop = 0; } },
      'session-checks-log': { tab: 'session', state: checkState, entries: checkEntries, after: () => { const s = document.getElementById('scroll'); s.scrollTop = s.scrollHeight; } },
      'team-edit-menu': { tab: 'team', state, entries, after: () => { document.querySelector('[data-more="codex-sol"]').click(); } },
      'team-edit': { tab: 'team', state, entries, scroll: '#mform', after: () => { document.querySelector('[data-more="codex-sol"]').click(); document.querySelector('[data-change]').click(); } },
      report: { tab: 'session', state: { ...state, running: false, undo: { available: true, entryId: 'r1', count: 10 }, job: { ...state.job, finished: true } }, entries: [entries[0], withCost, { kind: 'changes', id: 'c1', undone: true, files: report.files.slice(0, 3) }, { kind: 'cost', cost: { ...COST, accounts: COST.accounts.slice(1) } }] },
      history: { tab: 'history', state: { ...state, running: false, historyCount: 5 }, entries: [], history: HISTORY },
      'history-detail': { tab: 'history', state: { ...state, running: false, historyCount: 5 }, entries: [], history: HISTORY, after: () => { document.querySelector('[data-hopen]').click(); } },
      'history-empty': { tab: 'history', state: { ...state, running: false, historyCount: 0 }, entries: [], history: [] },
      'tokens-report': { tab: 'session', state: { ...state, running: false, job: { ...state.job, finished: true } }, entries: [entries[0], { ...report, cost: { ...COST, breakdown: BD } }] },
      'tokens-budget': { tab: 'session', state: { ...state, running: false, job: { ...state.job, finished: true } }, entries: [entries[0]], after: () => { document.querySelector('.tk-chip').click(); } },
      'tokens-budget-narrow': { tab: 'session', width: 300, state: { ...state, running: false, job: { ...state.job, finished: true } }, entries: [entries[0]], after: () => { document.querySelector('.tk-chip').click(); } },
      'tokens-live': { tab: 'session', state, entries: [entries[0]], scroll: '.tk-live' },
      'tokens-usage': { tab: 'usage', state: { ...state, running: false }, entries: [], after: () => { const s = document.getElementById('scroll'); s.scrollTop += document.querySelector('.tk-fc').getBoundingClientRect().top - 150; } },
      'tokens-scorecard': { tab: 'usage', state: { ...state, running: false }, entries: [], after: () => { const s = document.getElementById('scroll'); s.scrollTop = s.scrollHeight; } },
      'tokens-history': { tab: 'history', state: { ...state, running: false, historyCount: 5 }, entries: [], history: HISTORY.map((h, i) => i ? h : { ...h, cost: { ...h.cost, breakdown: BD } }), after: () => { document.querySelector('[data-hopen]').click(); } },
      'delight-map': { tab: 'session', state: mapState, entries, after: () => { document.querySelector('[data-dc="dl-map"]').click(); document.getElementById('task').scrollIntoView({ block: 'start' }); } },
      'delight-map-narrow': { tab: 'session', width: 300, state: mapState, entries, after: () => { document.querySelector('[data-dc="dl-map"]').click(); document.getElementById('task').scrollIntoView({ block: 'start' }); } },
      'delight-report': { tab: 'history', state: { ...state, running: false, historyCount: 5 }, entries: [], history: HISTORY, after: () => { document.querySelector('[data-hopen]').click(); } },
      'delight-replay': { tab: 'session', state: { ...doneState }, entries, after: `(() => { window.postMessage(${JSON.stringify(replayPlan)}, '*'); })()` },
      'delight-done': { tab: 'session', state: doneState, entries: [entries[0], { ...report, id: 'r2', t: Date.now(), cost: COST }], after: () => { const s = document.getElementById('scroll'); s.scrollTop = s.scrollHeight; } },
      empty: { tab: 'session', state: { ...state, running: false, job: null, stats: {}, accounts: { ...state.accounts, codex: { installed: true, connected: false, detail: 'Sign in required', windows: [] }, claude: { ...state.accounts.claude, installed: false, connected: false, windows: [] } } }, entries: [] },
      approve: { tab: 'session', after: () => { const s = document.getElementById('scroll'); s.scrollTop = s.scrollHeight; }, state: { ...state, ext: { eco: { ...state.ext.eco, dial: 'eco', estimate: { current: { packages: 3, minutes: 5, accounts: [{ account: 'Claude', pct: 3 }, { account: 'Codex', pct: 2 }] }, max: { packages: 3, minutes: 8, accounts: [{ account: 'Claude', pct: 6 }, { account: 'Codex', pct: 3 }] }, eco: { packages: 3, minutes: 5, accounts: [{ account: 'Claude', pct: 3 }, { account: 'Codex', pct: 2 }] } } } }, running: false, canResume: false, job: { ...state.job, status: 'Plan ready for your approval · 3 packages', next: 'Approve the plan to start building, or describe what to change.',
        awaitingApproval: true, workflow: { phase: 'approve', packages: [
          { index: 0, goal: 'Parse plan windows from each CLI', files: 'src/usage.js, test/usage.test.js', check: 'npm test passes with the new fixtures', status: 'work', failures: 0 },
          { index: 1, goal: 'Account cards with reset countdowns', files: 'media/panel.js, media/panel.css', check: 'Screenshot shows every account with its reset time', status: 'work', failures: 0 },
          { index: 2, goal: 'Route around full per-model windows', files: 'src/router.js', check: 'Router tests cover the Opus-only window', status: 'work', failures: 0 }] } } },
        entries: [entries[0], { kind: 'plan', text: 'Parse first, then the cards, then **routing** so workers avoid the lead account.', packages: [
          { goal: 'Parse plan windows from each CLI' }, { goal: 'Account cards with reset countdowns' }, { goal: 'Route around full per-model windows' }] }] },
      'chat-cached': { tab: 'session', mode: 'direct', width: 300, state: { ...state, running: false, job: null }, entries: [
        { kind: 'user', text: 'Where does the panel get its weekly usage?', mode: 'direct' },
        { kind: 'agent', id: 'a1', profile: 'sonnet', cachedQuestion: 'Where does the panel get its weekly usage?', text: 'The panel reads the weekly window in `src/usage.js`. It includes usage across all workspaces on the same account.' }] },
      'approve-narrow': { tab: 'session', width: 300, after: () => { const s = document.getElementById('scroll'); s.scrollTop = s.scrollHeight; }, state: { ...state, ext: { eco: { ...state.ext.eco, dial: 'eco', estimate: { current: { packages: 3, minutes: 5, accounts: [{ account: 'Claude', pct: 3 }, { account: 'Codex', pct: 2 }] }, max: { packages: 3, minutes: 8, accounts: [{ account: 'Claude', pct: 6 }, { account: 'Codex', pct: 3 }] }, eco: { packages: 3, minutes: 5, accounts: [{ account: 'Claude', pct: 3 }, { account: 'Codex', pct: 2 }] } } } }, running: false, canResume: false, job: { ...state.job, awaitingApproval: true, workflow: { phase: 'approve', packages: [] } } }, entries: [entries[0], { kind: 'plan', text: 'Parse first, then the cards.', packages: [{ goal: 'Parse plan windows from each CLI' }] }] },
      steer: { tab: 'session', state: { ...state, ext: { ...state.ext, steer: { notes: [{ index: 1, text: 'Reuse the 30 s tick for the countdown instead of a new timer.', sent: false }] } } }, entries, after: () => { const i = document.querySelector('.sn-in'); i.value = 'Keep the cards at 300 px wide'; i.dispatchEvent(new Event('input', { bubbles: true })); }, scroll: '.sn' },
      'plan-edit': { tab: 'session', state: { ...customState, running: false, canResume: false, profiles: state.profiles, job: { ...state.job, status: 'Plan ready for your approval · 4 packages', next: 'Approve the plan to start building, or describe what to change.',
        awaitingApproval: true, workflow: { phase: 'approve', packages: [
          { index: 0, goal: 'Parse plan windows from each CLI', files: 'src/usage.js, test/usage.test.js', check: 'npm test passes with the new fixtures', status: 'work', failures: 0, profile: 'haiku', effort: 'low' },
          { index: 1, goal: 'Account cards with reset countdowns', files: 'media/panel.js, media/panel.css', check: 'Screenshot shows every account with its reset time', status: 'work', failures: 0 },
          { index: 2, goal: 'Route around full per-model windows', files: 'src/router.js', check: 'Router tests cover the Opus-only window', status: 'work', failures: 0, tier: 'supervisor' },
          { index: 3, goal: 'Document the new windows', files: 'media/panel.js, README.md', check: 'README lists every window', status: 'work', failures: 0, role: 'docs-writer' }] } } },
        entries: [entries[0], { kind: 'plan', text: 'Parse first, then the cards, then **routing** so workers avoid the lead account.', packages: [{ goal: 'Parse plan windows from each CLI' }] }],
        after: () => { document.querySelectorAll('.pe-more summary')[0].click(); document.querySelectorAll('.pe-p')[1].scrollIntoView({ block: 'start' }); } },
      chat: { tab: 'session', mode: 'direct', state: { ...state, running: false, job: { ...state.job, mode: 'direct', finished: true } }, entries: [
        { kind: 'user', text: 'Why does the weekly bar look lower than on claude.ai?', mode: 'direct' },
        { kind: 'route', profile: 'sonnet', phase: 'direct', text: 'first choice for supervisor · continues its own session (cached context)' },
        { kind: 'agent', profile: 'sonnet', text: 'It reads the same window. The panel showed **workspace** totals before, which is why it looked lower.\n\nCheck it with:\n```sh\nclaude auth status --json\n```\n- Current session resets every 5 hours\n- Weekly resets on your plan day' }] }
    }).filter(([n]) => !process.env.SCENES || process.env.SCENES.split(',').includes(n))))) {
      if (process.env.ONLY && !process.env.ONLY.split(',').some(n => name.startsWith(n))) continue;
      if (theme === 'light' && !['stage', 'stage-wide', 'stage-more', 'run-open', 'run-open-wide', 'working-wide', 'team-wide', 'usage-wide', 'review', 'timeline', 'session', 'usage', 'overhead', 'report', 'approve', 'team', 'roles', 'roles-pool', 'roles-popover', 'roles-new', 'roles-delete', 'roles-more', 'playbook', 'playbook-edit', 'session-checks', 'session-checks-log', 'team-form', 'team-picker', 'team-edit-menu', 'team-edit', 'history', 'history-detail', 'steer', 'plan-edit', 'kit-mention', 'kit-team-menu', 'kit-memory', 'kit-recipe', 'delight-map', 'delight-report', 'delight-replay', 'delight-done'].includes(name)) continue;
      const page = await browser.newPage({ viewport: { width: setup.width || Number(process.env.PREVIEW_W) || 340, height: Number(process.env.PREVIEW_H) || 860 }, deviceScaleFactor: 2 });
      await page.addInitScript(ui => { window.__ui = ui; }, { tab: setup.tab, mode: setup.mode || 'workflow', preference: 'auto', ...(setup.ui || {}) });
      await page.goto('file://' + file);
      await page.evaluate(({ s, e, h }) => { window.postMessage({ type: 'log', entries: e }, '*'); window.postMessage({ type: 'state', state: s }, '*'); if (h) window.postMessage({ type: 'history', items: h }, '*'); }, { s: setup.state, e: setup.entries, h: setup.history });
      for (const [cli, configDir] of [['claude', ''], ['codex', ''], ['claude', '~/.claude-work']]) await page.evaluate(m => window.postMessage(m, '*'), { type: 'models', cli, configDir, catalog: CATS[cli] });
      if (setup.data) await page.evaluate(m => window.postMessage(m, '*'), { type: 'review:data', ...setup.data });
      await page.waitForTimeout(1300);
      if (name === 'session') { await page.click('.pk[data-i="0"] .pk-head'); await page.waitForTimeout(100); }
      page.on('pageerror', e => console.error(name, 'pageerror', e.message));
      if (setup.after) { await page.evaluate(setup.after, MENTIONS).catch(e => { throw new Error(name + ': ' + e.message); }); await page.waitForTimeout(200); }
      if (setup.scroll) await page.evaluate(sel => document.querySelector(sel).scrollIntoView({ block: 'center' }), setup.scroll);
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
