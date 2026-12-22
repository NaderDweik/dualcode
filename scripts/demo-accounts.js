// Dev-only: records docs/accounts.gif, adding a second Claude subscription and another provider from the panel.
// Usage: PW_MODULE=/path/to/node_modules/playwright node scripts/demo-accounts.js   (needs ffmpeg; run inside a memory cap)
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(process.env.PW_MODULE || 'playwright');
const { harness, media } = require('./panel-harness');

const W = 360, H = 720, SCALE = 2;
const work = process.env.DEMO_TMP || path.join(require('node:os').tmpdir(), 'dualcode-demo-accounts');
const gif = path.join(__dirname, '..', 'docs', 'accounts.gif');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const now = Date.now(), H1 = 36e5, at = ms => new Date(now + ms).toISOString();
const DIR = '/Users/you/.claude-2', ACC2 = 'claude:' + DIR;
const claude = [
  { id: 'opus', label: 'Claude Opus', cli: 'claude', model: 'opus', account: 'claude', enabled: true },
  { id: 'sonnet', label: 'Claude Sonnet', cli: 'claude', model: 'sonnet', account: 'claude', enabled: true },
  { id: 'haiku', label: 'Claude Haiku', cli: 'claude', model: 'haiku', account: 'claude', enabled: true }];
const codex = [{ id: 'codex', label: 'Codex', cli: 'codex', model: '', account: 'codex', enabled: true }];
const twins = claude.map(p => ({ ...p, id: p.id + '-2', label: p.label + ' · 2', account: ACC2, configDir: '~/.claude-2' }));
const agy = [{ id: 'antigravity', label: 'Antigravity', cli: 'antigravity', model: '', account: 'antigravity', enabled: true }];
const clis = [
  { id: 'claude', label: 'Claude Code', installed: true, multi: true }, { id: 'codex', label: 'Codex', installed: true, multi: true },
  { id: 'gemini', label: 'Gemini CLI', installed: false, multi: true }, { id: 'antigravity', label: 'Antigravity CLI', installed: true },
  { id: 'cursor', label: 'Cursor Agent', installed: false }, { id: 'opencode', label: 'OpenCode', installed: false },
  { id: 'copilot', label: 'Copilot CLI', installed: false, multi: true }, { id: 'qwen', label: 'Qwen Code', installed: false },
  { id: 'aider', label: 'Aider', installed: false }, { id: 'ollama', label: 'Ollama', installed: false, local: true }, { id: 'lmstudio', label: 'LM Studio', installed: true, local: true }];
const win = (id, label, used, reset) => ({ id, label, appliesTo: 'all', usedPercent: used, resetsAt: at(reset) });
const accounts = {
  claude: { connected: true, installed: true, plan: 'Max', detail: 'Subscription', observedAt: at(-60000), windows: [win('five_hour', 'Current session', 91, 1.4 * H1), win('seven_day', 'Weekly · All models', 64, 70 * H1)] },
  codex: { connected: true, installed: true, plan: 'Plus', detail: 'Subscription', observedAt: at(-60000), windows: [win('codex:primary', 'Current session', 38, 2.2 * H1)] }
};
const base = { cwd: '/Users/you/projects/webapp', folder: 'webapp', trusted: true, activeFile: 'src/App.tsx', running: false, busyElsewhere: false, now,
  chains: { lead: ['opus', 'codex'], supervisor: ['sonnet', 'codex'], worker: ['haiku', 'codex'], reviewer: ['sonnet', 'codex'] },
  job: null, canResume: false, stats: {}, problems: [], clis, profiles: claude.concat(codex), accounts };

const CURSOR = `<div id="cur" style="position:fixed;left:0;top:0;z-index:99999;pointer-events:none;transform:translate(${W * SCALE * .55}px,${H * SCALE * .5}px);transition:transform .62s cubic-bezier(.22,.8,.24,1)">
<svg width="34" height="40" viewBox="0 0 17 20"><path d="M1 1v15.5l4.2-3.9 2.7 6 2.6-1.2-2.7-5.8h5.9z" fill="#fff" stroke="#111" stroke-width="1.1" stroke-linejoin="round"/></svg>
<i id="ring" style="position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;border:2px solid #4c9aff;opacity:0"></i></div>`;

(async () => {
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const file = path.join(media, '.preview-demo-accounts.html');
  fs.writeFileSync(file, harness('dark', `html,body{margin:0;overflow:hidden;width:${W * SCALE}px;height:${H * SCALE}px}.app{width:${W}px;height:${H}px !important;transform:scale(${SCALE});transform-origin:0 0}.accts{grid-template-columns:1fr !important}`));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W * SCALE, height: H * SCALE }, recordVideo: { dir: work, size: { width: W * SCALE, height: H * SCALE } } });
  const t0 = Date.now();
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__ui = { tab: 'session', mode: 'workflow', preference: 'auto' }; });
  await page.goto('file://' + file);
  await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), CURSOR);
  const post = (type, data) => page.evaluate(m => window.postMessage(m, '*'), { type, ...data });
  const state = extra => post('state', { state: { ...base, ...extra } });
  // Glide the pointer to an element, press, then click it for real.
  const click = async (sel, pause = 380) => {
    const box = await page.locator(sel).first().boundingBox();
    await page.evaluate(([x, y]) => { document.getElementById('cur').style.transform = `translate(${x}px,${y}px)`; }, [box.x + box.width * .5, box.y + box.height * .55]);
    await sleep(720);
    await page.evaluate(() => { const r = document.getElementById('ring'); r.animate([{ opacity: .9, transform: 'scale(.4)' }, { opacity: 0, transform: 'scale(1.6)' }], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' }); });
    await page.locator(sel).first().click();
    await sleep(pause);
  };

  await post('log', { entries: [] });
  await state({});
  for (let i = 0; i < 8; i++) await sleep(400); // pre-roll: the screencast drops its first seconds
  const head = (Date.now() - t0) / 1000;
  await sleep(900);

  // 1. Claude is at 91 % of its session. Add a second Claude subscription from the header.
  await click('#btn-addacct', 1100);
  await click('[data-addacct="claude"]', 300);
  await state({ profiles: claude.concat(twins, codex), accounts: { ...accounts, [ACC2]: { connected: false, installed: true, windows: [] } } });
  await post('toast', { text: 'Sign in with your other Claude Code account in the terminal.' });
  await post('added', { cli: 'claude', id: 'opus-2' });
  await page.evaluate(() => document.querySelector('.acct:nth-child(2)')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  await sleep(2200);
  // Signed in: the second plan shows up with its own usage, and its seat appears as C2.
  await state({ profiles: claude.concat(twins, codex), accounts: { ...accounts, [ACC2]: { connected: true, installed: true, plan: 'Pro', detail: 'Subscription', observedAt: at(-1000),
    windows: [win('five_hour', 'Current session', 2, 4.8 * H1), win('seven_day', 'Weekly · All models', 9, 120 * H1)] } } });
  await sleep(2200);

  // 2. Bring in another provider.
  await page.evaluate(() => document.getElementById('acct-add')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  await sleep(900);
  await click('[data-addother]', 1300);
  await click('[data-addacct="antigravity"]', 300);
  const all = claude.concat(twins, codex, agy);
  await state({ profiles: all, accounts: { ...accounts, [ACC2]: { connected: true, installed: true, plan: 'Pro', detail: 'Subscription', observedAt: at(-1000),
    windows: [win('five_hour', 'Current session', 2, 4.8 * H1), win('seven_day', 'Weekly · All models', 9, 120 * H1)] },
    antigravity: { connected: true, installed: true, compatible: true, plan: 'AI Pro', detail: 'Subscription', observedAt: at(-1000), windows: [] } } });
  await post('added', { cli: 'antigravity', id: 'antigravity' });
  await post('toast', { text: 'Antigravity CLI added. Its card on this tab shows if it needs a sign-in.' });
  await sleep(1600);

  // 3. The team now spans four plans: back to the top to show the seats.
  await page.evaluate(() => document.getElementById('scroll').scrollTo({ top: 0, behavior: 'smooth' }));
  await page.evaluate(([x, y]) => { document.getElementById('cur').style.transform = `translate(${x}px,${y}px)`; }, [W * SCALE * .5, H * SCALE * .35]);
  await sleep(3200);

  const end = (Date.now() - t0) / 1000;
  const video = page.video();
  await page.close(); await ctx.close(); await browser.close();
  fs.unlinkSync(file);
  const raw = await video.path();
  const pal = path.join(work, 'palette.png'), vf = 'fps=12,scale=360:-1:flags=lanczos';
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', raw]).toString());
  const ss = ['-ss', Math.max(0, head - Math.max(0, end - dur) - 0.05).toFixed(2)];
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...ss, '-i', raw, '-vf', `${vf},palettegen=stats_mode=diff:max_colors=72`, pal], { stdio: 'inherit' });
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...ss, '-i', raw, '-i', pal, '-lavfi', `${vf}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, '-loop', '0', gif], { stdio: 'inherit' });
  console.log(gif, (fs.statSync(gif).size / 1048576).toFixed(2) + ' MB');
  fs.rmSync(work, { recursive: true, force: true });
})().catch(e => { console.error(e); process.exit(1); });
