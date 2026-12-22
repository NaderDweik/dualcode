// Dev-only: composes the README / Marketplace images (docs/showcase/*.png) from panel renders.
// 1) render panel shots:  PREVIEW_W=400 PREVIEW_H=820 SCENES=... node scripts/preview.js <shots>
// 2) compose:             SHOTS=<shots> node scripts/showcase.js
// Needs Playwright (PW_MODULE). Heavy: run inside a memory cap.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PW_MODULE || 'playwright');

const SHOTS = process.env.SHOTS;
const OUT = path.join(__dirname, '..', 'docs', 'showcase');
const LOGO = 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, '..', 'media', 'logo.png')).toString('base64');
const img = name => 'data:image/png;base64,' + fs.readFileSync(path.join(SHOTS, 'dark-' + name + '.png')).toString('base64');

const css = `
*{box-sizing:border-box;margin:0}
html,body{width:1600px;height:900px;background:#0b0c0e;overflow:hidden}
body{font-family:"Adwaita Sans","Inter",system-ui,sans-serif;color:#e8e9ec;-webkit-font-smoothing:antialiased;position:relative}
body:before{content:"";position:absolute;inset:0;background-image:radial-gradient(rgba(255,255,255,.055) 1px,transparent 1px);background-size:24px 24px;mask-image:radial-gradient(ellipse 70% 80% at 70% 50%,#000 30%,transparent 80%)}
body:after{content:"";position:absolute;width:900px;height:900px;right:-120px;top:-60px;background:radial-gradient(closest-side,rgba(76,154,255,.13),transparent);pointer-events:none}
.copy{position:absolute;left:88px;top:0;bottom:0;width:540px;display:flex;flex-direction:column;justify-content:center;z-index:2}
.brand{display:flex;align-items:center;gap:12px;margin-bottom:44px;font-weight:600;font-size:20px;letter-spacing:-.01em}
.brand img{width:36px;height:36px}
.eyebrow{font:600 13px/1 "Fira Code",monospace;letter-spacing:.14em;text-transform:uppercase;color:#4c9aff;margin-bottom:22px}
h1{font-size:58px;line-height:1.04;letter-spacing:-.035em;font-weight:700}
h2{font-size:50px;line-height:1.06;letter-spacing:-.03em;font-weight:700}
h1 em,h2 em{font-style:normal;color:#4c9aff}
p{margin-top:24px;font-size:19px;line-height:1.55;color:#9da1aa;max-width:480px}
ul{list-style:none;padding:0;margin-top:30px;display:grid;gap:14px}
li{display:flex;gap:12px;font-size:16px;line-height:1.45;color:#c9ccd2}
li:before{content:"";flex:none;width:6px;height:6px;margin-top:9px;border-radius:50%;background:#4c9aff;box-shadow:0 0 0 4px rgba(76,154,255,.15)}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:34px}
.chips span{font:500 13px/1 "Fira Code",monospace;padding:8px 11px;border:1px solid rgba(255,255,255,.1);border-radius:7px;color:#c9ccd2;background:rgba(255,255,255,.025)}
.stage{position:absolute;top:0;bottom:0;right:0;left:700px;z-index:1}
.win{position:absolute;width:400px;border-radius:14px;overflow:hidden;background:#1b1c1f;border:1px solid rgba(255,255,255,.09);
  box-shadow:0 1px 0 rgba(255,255,255,.06) inset,0 50px 100px -20px rgba(0,0,0,.75),0 30px 60px -30px rgba(0,0,0,.8)}
.win img{display:block;width:400px}
.bar{height:30px;display:flex;align-items:center;gap:7px;padding:0 13px;background:#151618;border-bottom:1px solid rgba(255,255,255,.06)}
.bar i{width:10px;height:10px;border-radius:50%;background:#2c2e33}
.bar b{margin-left:8px;font:500 11.5px/1 "Adwaita Sans",sans-serif;color:#7d818a;letter-spacing:.02em}
.tag{position:absolute;font:600 12px/1 "Fira Code",monospace;letter-spacing:.12em;text-transform:uppercase;color:#7d818a}
.tag b{color:#4c9aff;margin-right:8px}
`;

const win = (shot, title, style, crop = 0, h = 760) =>
  `<div class="win" style="${style};transform-origin:top left"><div class="bar"><i></i><i></i><i></i><b>${title}</b></div><div style="height:${h}px;overflow:hidden"><img src="${img(shot)}" style="margin-top:-${crop}px"></div></div>`;
const page = (copy, stage) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div class="copy">${copy}</div><div class="stage">${stage}</div></body></html>`;
const brand = `<div class="brand"><img src="${LOGO}">DualCode</div>`;

const SLIDES = {
  hero: page(
    brand + `<h1>Every coding agent you pay for, working as <em>one team.</em></h1>
    <p>Claude Code, Codex, Antigravity and any other coding CLI. One plans, the others build in parallel, a third reviews, and the lead signs off.</p>
    <div class="chips"><span>Claude Code</span><span>Codex</span><span>Antigravity CLI</span><span>Cursor Agent</span><span>Copilot CLI</span><span>+ any CLI</span></div>`,
    win('report', 'DualCode · Done', 'left:70px;top:120px;transform:scale(.86);transform-origin:top left;opacity:.85', 0, 720) +
    win('delight-map', 'DualCode · Working', 'left:400px;top:46px;z-index:2;transform:scale(.94);transform-origin:top left', 0, 820)),
  review: page(
    `<div class="eyebrow">Stay in control</div><h2>Nothing lands until <em>you</em> say so.</h2>
    <p>Every package is checked by a second model against its own done-check. Then you accept or reject each hunk.</p>
    <ul><li>Approve the plan before anything is built</li><li>Steer a running package with one note</li><li>A restore point after every step, and one-click undo</li></ul>`,
    win('review', 'Review before it lands', 'left:0;top:64px;transform:scale(.9)', 0, 820) +
    win('steer', 'Steer a running task', 'left:400px;top:104px;transform:scale(.9)', 0, 820)),
  team: page(
    `<div class="eyebrow">Any model, any role</div><h2>Build the team <em>you</em> want.</h2>
    <p>Pick a model and a reasoning level for each role. Mix providers freely: Opus leads, Codex and Antigravity build, Sonnet reviews.</p>
    <ul><li>Every model of every connected CLI, read live</li><li>Your own roles: a security reviewer, a docs writer</li><li>One playbook of rules for every model</li></ul>`,
    win('roles', 'Team', 'left:0;top:64px;transform:scale(.9)', 0, 820) +
    win('roles-pool', 'Pick any model', 'left:400px;top:104px;transform:scale(.9)', 0, 820)),
  plans: page(
    `<div class="eyebrow">All your subscriptions</div><h2>Hit a limit? The work <em>keeps going.</em></h2>
    <p>DualCode reads the same usage your plan page shows, spreads work across accounts, and moves a step to another plan when one fills up.</p>
    <ul><li>Add a second Claude or Codex account in one click</li><li>Bring any coding CLI, or a custom command</li><li>When every plan is full, it waits and resumes at the reset</li></ul>`,
    win('usage-two', 'Usage', 'left:0;top:64px;transform:scale(.9)', 0, 820) +
    win('usage-other', 'Add a provider', 'left:400px;top:104px;transform:scale(.9)', 0, 820))
};

(async () => {
  if (!SHOTS) throw new Error('Set SHOTS to the folder of panel renders.');
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    const pg = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
    for (const [name, html] of Object.entries(SLIDES)) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(name)) continue;
      await pg.setContent(html, { waitUntil: 'load' });
      await pg.evaluate(() => document.fonts.ready);
      const file = path.join(OUT, name + '.png');
      await pg.screenshot({ path: file });
      console.log(file);
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
