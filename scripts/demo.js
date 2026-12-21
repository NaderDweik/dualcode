// Dev-only: records the README demo GIF (docs/demo.gif) by driving the real panel with scripted messages.
// Usage: npm run demo      (needs Playwright: PW_MODULE=/path/to/node_modules/playwright, plus ffmpeg on PATH)
// Heavy: run it inside a memory cap, e.g.  systemd-run --user --scope -q -p MemoryMax=3G -p MemorySwapMax=1G -- npm run demo
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(process.env.PW_MODULE || 'playwright');
const { harness, media } = require('./panel-harness');

const W = 360, H = 720, SCALE = Number(process.env.DEMO_SCALE || 2);
const work = process.env.DEMO_TMP || path.join(require('node:os').tmpdir(), 'dualcode-demo');
const gif = path.join(__dirname, '..', 'docs', 'demo.gif');
const GIF_FPS = Number(process.env.DEMO_FPS || 12), GIF_W = Number(process.env.DEMO_WIDTH || 360);
const PACE = Number(process.env.DEMO_PACE || 0.6); // <1 speeds the story up
const sleep = ms => new Promise(r => setTimeout(r, ms * PACE));

const now = Date.now(), H1 = 36e5, at = ms => new Date(now + ms).toISOString();
const GOAL = 'Add a dark mode toggle to the settings page';
const profiles = [
  { id: 'opus', label: 'Claude Opus', cli: 'claude', model: 'opus', account: 'claude', enabled: true },
  { id: 'sonnet', label: 'Claude Sonnet', cli: 'claude', model: 'sonnet', account: 'claude', enabled: true },
  { id: 'haiku', label: 'Claude Haiku', cli: 'claude', model: 'haiku', account: 'claude', enabled: true },
  { id: 'codex', label: 'Codex', cli: 'codex', model: '', account: 'codex', enabled: true }];
const base = {
  cwd: '/Users/you/projects/webapp', folder: 'webapp', trusted: true, activeFile: 'src/App.tsx', running: false, busyElsewhere: false, now, profiles,
  chains: { lead: ['opus', 'codex'], supervisor: ['sonnet', 'codex'], worker: ['haiku', 'codex'], reviewer: ['sonnet', 'codex'] },
  accounts: {
    claude: { connected: true, installed: true, plan: 'Max', detail: 'Subscription', observedAt: at(-60000), windows: [
      { id: 'five_hour', label: 'Current session', appliesTo: 'all', usedPercent: 28, resetsAt: at(3.1 * H1) },
      { id: 'seven_day', label: 'Weekly · All models', appliesTo: 'all', usedPercent: 12, resetsAt: at(70 * H1) }] },
    codex: { connected: true, installed: true, plan: 'Plus', detail: 'Subscription', observedAt: at(-60000), windows: [
      { id: 'codex:primary', label: 'Current session', appliesTo: 'all', usedPercent: 17, resetsAt: at(2.2 * H1) }] } },
  job: null, canResume: false, stats: {}, problems: [], clis: []
};
const pk = [
  { index: 0, goal: 'Theme store that remembers the choice', files: 'src/theme.js, test/theme.test.js', check: 'npm test passes for the theme store' },
  { index: 1, goal: 'Dark palette for the settings page', files: 'src/styles/dark.css, src/App.tsx', check: 'Settings page renders with the dark palette' },
  { index: 2, goal: 'Toggle switch in the settings page', files: 'src/settings/SettingsPage.tsx', check: 'Toggle flips the theme and persists on reload' }];
const job = (phase, status, packages, extra = {}) => ({ goal: GOAL, mode: 'workflow', preference: 'auto', finished: false, wake: 0, status, next: '',
  workflow: { phase, packages: packages.map(p => ({ failures: 0, by: '', status: 'work', ...p })) }, ...extra });
const P = (i, o) => ({ ...pk[i], ...o });
const STREAM = [
  'I will start with the theme store, since the toggle depends on it.',
  'Edit · src/theme.js',
  'Saving the choice in localStorage and falling back to the system setting.',
  '$ npm test',
  '> node --test test/*.test.js',
  'ok 1 - theme defaults to system setting',
  'ok 2 - theme choice is saved',
  'ok 3 - theme choice survives a reload',
  '# pass 3'];

(async () => {
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(path.dirname(gif), { recursive: true });
  const file = path.join(media, '.preview-demo.html');
  fs.writeFileSync(file, harness('dark', `html,body{margin:0;overflow:hidden;width:${W * SCALE}px;height:${H * SCALE}px}.app{width:${W}px;height:${H}px !important;transform:scale(${SCALE});transform-origin:0 0}`));
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox', '--no-zygote', '--disable-gpu'] } : {});
  const ctx = await browser.newContext({ viewport: { width: W * SCALE, height: H * SCALE }, recordVideo: { dir: work, size: { width: W * SCALE, height: H * SCALE } } });
  const wait = ms => sleep(ms);
  const t0 = Date.now();
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__ui = { tab: 'session', mode: 'workflow', preference: 'auto' }; });
  await page.goto('file://' + file);
  const post = (type, data) => page.evaluate(m => window.postMessage(m, '*'), { type, ...data });
  const state = (s, extra) => post('state', { state: { ...base, ...extra, job: s } });
  const entry = e => post('entry', { entry: e });

  // 1. Empty session, setup done, quick actions visible.
  await post('log', { entries: [] });
  await state(null);
  // Pre-roll: Chromium's screencast can drop the first couple of seconds, so idle here and cut it off below.
  await page.focus('#prompt');
  for (let i = 0; i < 8; i++) { await sleep(400 / PACE); await page.evaluate(i => document.getElementById('prompt')[i % 2 ? 'focus' : 'blur'](), i); }
  await page.focus('#prompt');
  await sleep(300 / PACE);
  const head = (Date.now() - t0) / 1000; // wall time at which the story really starts
  for (const ch of GOAL) {
    await page.evaluate(c => { const t = document.getElementById('prompt'); t.value += c; t.dispatchEvent(new Event('input', { bubbles: true })); }, ch);
    await sleep(36 + Math.random() * 28);
  }
  await wait(650);

  // 2. Send.
  await page.evaluate(() => document.getElementById('prompt').value = '');
  await page.evaluate(() => document.getElementById('prompt').dispatchEvent(new Event('input', { bubbles: true })));
  await entry({ kind: 'user', text: GOAL, mode: 'workflow', preference: 'auto' });
  await state(job('plan', 'Planning', []), { running: true });
  await wait(500);
  await entry({ kind: 'route', profile: 'opus', phase: 'plan', text: 'first choice for lead · 28% of Current session' });
  await wait(1500);

  // 3. Plan ready, two packages start in parallel.
  await entry({ kind: 'step', profile: 'opus', phase: 'plan', text: 'Plan ready: 3 packages. Store first, then the palette and the toggle.' });
  await state(job('plan', 'Plan ready · 3 packages', pk.map(p => ({ ...p }))), { running: true });
  await wait(900);
  await entry({ kind: 'route', profile: 'haiku', phase: 'work', index: 0, text: 'first choice for worker · in its own worktree' });
  await wait(250);
  await entry({ kind: 'route', profile: 'codex', phase: 'work', index: 1, text: 'first choice for worker · in its own worktree' });
  const live = tail => job('work', 'Building · 0 of 3 packages verified', [P(0, { running: true, phase: 'work', by: '', tail }), P(1, { running: true, phase: 'work' }), P(2)]);
  await state(live(''), { running: true });
  await wait(700);
  let text = '';
  for (let i = 0; i < STREAM.length; i++) {
    text += (text ? '\n' : '') + STREAM[i];
    await post('stream', { index: 0, text });
    await sleep(i === 2 || i === 3 ? 750 : 420);
  }
  await wait(700);

  // 4. Packages verify one by one, then Review and Final.
  await state(job('work', 'Building · 0 of 3 packages verified', [P(0, { status: 'review', tail: text, by: 'haiku' }), P(1, { running: true }), P(2)]), { running: true });
  await wait(900);
  await page.click('.pk[data-i="0"] .pk-head');
  await wait(500);
  await state(job('work', 'Building · 1 of 3 packages verified', [P(0, { status: 'done', by: 'haiku', report: 'The theme store saves the choice and follows the system setting by default.' }), P(1, { running: true }), P(2, { running: true, tail: 'Reading src/settings/SettingsPage.tsx to see where the toggle belongs.' })]), { running: true });
  await entry({ kind: 'route', profile: 'haiku', phase: 'work', index: 2, text: 'first choice for worker · in its own worktree' });
  await entry({ kind: 'step', profile: 'sonnet', phase: 'review', index: 0, text: 'Verified: 3 tests pass and the choice survives a reload.' });
  await wait(1300);
  await state(job('work', 'Building · 1 of 3 packages verified', [P(0, { status: 'done', by: 'haiku' }), P(1, { status: 'review', by: 'codex' }), P(2, { running: true })]), { running: true });
  await wait(900);
  await state(job('work', 'Building · 2 of 3 packages verified', [P(0, { status: 'done', by: 'haiku' }), P(1, { status: 'done', by: 'codex' }), P(2, { running: true, tail: 'Edit · src/settings/SettingsPage.tsx\nAdding the toggle next to the language setting.' })]), { running: true });
  await entry({ kind: 'step', profile: 'sonnet', phase: 'review', index: 1, text: 'Verified: the settings page renders in the dark palette.' });
  await wait(1200);
  await state(job('work', 'Building · 2 of 3 packages verified', [P(0, { status: 'done', by: 'haiku' }), P(1, { status: 'done', by: 'codex' }), P(2, { status: 'review', by: 'haiku' })]), { running: true });
  await wait(800);
  await state(job('review', 'Review · all 3 packages built', [P(0, { status: 'done', by: 'haiku' }), P(1, { status: 'done', by: 'codex' }), P(2, { status: 'done', by: 'haiku' })]), { running: true });
  await entry({ kind: 'route', profile: 'sonnet', phase: 'review', text: 'first choice for reviewer · 29% of Current session' });
  await wait(1400);
  await state(job('final', 'Final pass', [P(0, { status: 'done', by: 'haiku' }), P(1, { status: 'done', by: 'codex' }), P(2, { status: 'done', by: 'haiku' })]), { running: true });
  await entry({ kind: 'route', profile: 'opus', phase: 'final', text: 'first choice for lead · 31% of Current session' });
  await wait(1300);

  // 5. Final report.
  const files = [{ path: 'src/theme.js', status: 'added' }, { path: 'src/styles/dark.css', status: 'added' }, { path: 'test/theme.test.js', status: 'added' },
    { path: 'src/settings/SettingsPage.tsx', status: 'modified' }, { path: 'src/App.tsx', status: 'modified' }];
  await entry({ kind: 'result', id: 'r1', text: 'The settings page now has a **dark mode** toggle. It follows your system setting by default and remembers your choice.\n- New theme store with 3 tests\n- Dark palette applies to the whole settings page', firstLook: 'The toggle at the top of Settings.', files,
    cost: { accounts: [{ account: 'Claude', label: 'Claude Opus', deltas: [{ label: 'Current session', delta: 4, reset: false }] }, { account: 'Codex', label: 'Codex', deltas: [{ label: 'Current session', delta: 2, reset: false }] }], tokens: { read: 96000, cached: 84500, written: 4200 }, durationMs: 3 * 60000 } });
  await state({ ...job('done', 'Done', [], {}), finished: true }, { undo: { available: true, entryId: 'r1', count: 5 } });
  await new Promise(r => setTimeout(r, 1100));
  await page.evaluate(() => { document.getElementById('scroll').scrollTo({ top: 99999, behavior: 'smooth' }); });
  await new Promise(r => setTimeout(r, 3300));

  const end = (Date.now() - t0) / 1000;
  const video = page.video();
  await page.close();
  await ctx.close();
  await browser.close();
  fs.unlinkSync(file);
  const raw = await video.path();
  console.log('recorded', raw, 'head', head.toFixed(2), 'end', end.toFixed(2));

  // Two-pass palette GIF: trim the page-load head, scale, loop forever.
  const pal = path.join(work, 'palette.png');
  const vf = `fps=${GIF_FPS},scale=${GIF_W}:-1:flags=lanczos`;
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', raw]).toString());
  const dropped = Math.max(0, end - dur); // seconds of wall time the recording lost at its start
  const ss = ['-ss', Math.max(0, head - dropped - 0.05).toFixed(2)];
  console.log('video', dur.toFixed(2), 'dropped', dropped.toFixed(2), 'ss', ss[1]);
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...ss, '-i', raw, '-vf', `${vf},palettegen=stats_mode=diff:max_colors=72`, pal], { stdio: 'inherit' });
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...ss, '-i', raw, '-i', pal, '-lavfi', `${vf}[x];[x][1:v]paletteuse=dither=${process.env.DEMO_DITHER || 'bayer:bayer_scale=5'}:diff_mode=rectangle`, '-loop', '0', gif], { stdio: 'inherit' });
  console.log(gif, (fs.statSync(gif).size / 1048576).toFixed(2) + ' MB');
  if (!process.env.DEMO_KEEP) fs.rmSync(work, { recursive: true, force: true });
})().catch(e => { console.error(e); process.exit(1); });
