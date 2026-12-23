'use strict';
// `dualcode dashboard`: one static HTML page with your DualCode numbers: tasks, time, tokens and what the routing
// saved, when you work, and how each model does on each kind of work. Built from the local store only; nothing is
// sent anywhere. Written to ~/.dualcode/dashboard.html.
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const num = n => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n || 0)));
const hrs = ms => { const m = Math.round((ms || 0) / 60000); return m < 60 ? m + ' min' : (m / 60).toFixed(m < 600 ? 1 : 0) + ' h'; };

function data(store, now = Date.now()) {
  const p = require('./progress').load(store), saved = store.get('cli.saved', null) || {}, track = store.get('trackRecord', []) || [];
  const byModel = {};
  for (const r of track) {
    if (!r?.by) continue;
    const m = (byModel[r.by] = byModel[r.by] || { n: 0, ok: 0, kinds: {} });
    m.n++; if (r.ok) m.ok++;
    const k = (m.kinds[r.kind || 'other'] = m.kinds[r.kind || 'other'] || { n: 0, ok: 0 }); k.n++; if (r.ok) k.ok++;
  }
  const days = new Set(p.days || []), weeks = [];
  const start = new Date(now); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - start.getDay() - 7 * 15);
  for (let w = 0; w < 16; w++) {
    const col = [];
    for (let d = 0; d < 7; d++) { const x = new Date(start); x.setDate(start.getDate() + w * 7 + d); const key = x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); col.push({ key, on: days.has(key), future: x.getTime() > now }); }
    weeks.push(col);
  }
  return { p, saved, byModel, weeks };
}

function html({ p, saved, byModel, weeks }, { title = 'DualCode', at = new Date() } = {}) {
  const tiles = [
    ['Tasks', num(p.tasks), num(p.quick + p.chats) + ' quick answers'],
    ['Time in runs', hrs(p.ms), 'streak ' + (p.streak || 0) + ' days · best ' + (p.best || 0)],
    ['Tokens', num(p.tokens), num(p.files) + ' files changed'],
    ['Saved by routing', saved.tasks ? '$' + Math.max(0, saved.top - saved.actual).toFixed(2) : '—', saved.tasks ? 'vs every step on Opus, API prices' : 'shows after a team task']
  ];
  const max = Math.max(1, ...p.hours);
  const bars = p.hours.map((v, h) => { const ht = Math.round((v / max) * 88); return `<rect x="${h * 14 + 2}" y="${96 - ht}" width="10" height="${Math.max(ht, 1)}" rx="2" class="${v ? 'bar' : 'bar0'}"><title>${h}:00 · ${v}</title></rect>`; }).join('');
  const cells = weeks.map((col, w) => col.map((d, i) => d.future ? '' : `<rect x="${w * 14}" y="${i * 14}" width="11" height="11" rx="2" class="${d.on ? 'on' : 'off'}"><title>${d.key}</title></rect>`).join('')).join('');
  const kinds = [...new Set(Object.values(byModel).flatMap(m => Object.keys(m.kinds)))].sort();
  const rows = Object.entries(byModel).sort((a, b) => b[1].n - a[1].n).map(([id, m]) => `<tr><th>${esc(id)}</th><td class="n">${m.n}</td><td class="n">${Math.round((m.ok / m.n) * 100)}%</td>${kinds.map(k => { const x = m.kinds[k]; return `<td class="n${x && x.n >= 4 ? '' : ' dim'}">${x ? Math.round((x.ok / x.n) * 100) + '% <span>' + x.n + '</span>' : '·'}</td>`; }).join('')}</tr>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · dashboard</title>
<style>
:root{--bg:#0f1115;--card:#171a21;--line:#262a33;--text:#e7e9ee;--dim:#8b92a1;--accent:#7c5cff;--accent2:#3a2f73}
@media (prefers-color-scheme:light){:root{--bg:#f6f7f9;--card:#fff;--line:#e3e6eb;--text:#151821;--dim:#606776;--accent:#5b3df5;--accent2:#ddd6ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:980px;margin:0 auto;padding:40px 24px 64px}h1{font-size:20px;margin:0 0 4px;letter-spacing:-.01em}.sub{color:var(--dim);margin:0 0 28px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 18px}.k{color:var(--dim);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.v{font-size:28px;font-weight:650;letter-spacing:-.02em;margin:6px 0 2px;font-variant-numeric:tabular-nums}.d{color:var(--dim);font-size:12.5px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px}@media(max-width:760px){.two{grid-template-columns:1fr}}
h2{font-size:13px;font-weight:600;margin:0 0 12px}svg{display:block;max-width:100%}.bar{fill:var(--accent)}.bar0{fill:var(--line)}.on{fill:var(--accent)}.off{fill:var(--line)}
.axis{fill:var(--dim);font-size:10px}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:7px 8px;border-top:1px solid var(--line);font-weight:500}
thead th{border-top:0;color:var(--dim);font-size:12px;font-weight:500}.n{text-align:right!important}td span{color:var(--dim);font-size:11px}td.dim{color:var(--dim)}.empty{color:var(--dim)}
footer{color:var(--dim);font-size:12px;margin-top:24px}
</style></head><body><main>
<h1>${esc(title)}</h1><p class="sub">Your numbers, from this computer only · ${esc(at.toLocaleString())}</p>
<section class="tiles">${tiles.map(([k, v, d]) => `<div class="card"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="d">${esc(d)}</div></div>`).join('')}</section>
<section class="two">
<div class="card"><h2>When you work</h2><svg viewBox="0 0 338 112" role="img" aria-label="Tasks by hour of day">${bars}<text x="2" y="110" class="axis">0h</text><text x="166" y="110" class="axis">12h</text><text x="320" y="110" class="axis">23h</text></svg></div>
<div class="card"><h2>Days with a task · last 16 weeks</h2><svg viewBox="0 0 224 98" role="img" aria-label="Active days">${cells}</svg></div>
</section>
<section class="card"><h2>How each model does, by kind of work</h2>${rows ? `<table><thead><tr><th>Model</th><th class="n">Steps</th><th class="n">First-try</th>${kinds.map(k => `<th class="n">${esc(k)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table><p class="d">First-try = the review passed without a fix round. Routing uses a kind once it has 4 or more steps (greyed until then).</p>` : '<p class="empty">Shows after a few team tasks.</p>'}</section>
<footer>DualCode ${esc(require('../../package.json').version)} · dualcode dashboard rebuilds this page</footer>
</main></body></html>`;
}

function write(store, home, now = Date.now()) {
  const fs = require('node:fs'), path = require('node:path'), file = path.join(home, 'dashboard.html');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(file, html(data(store, now), { at: new Date(now) }));
  return file;
}
function open(file) {
  const cp = require('node:child_process');
  const [bin, args] = process.platform === 'darwin' ? ['open', [file]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', file]] : ['xdg-open', [file]];
  try { cp.spawn(bin, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); return true; } catch { return false; }
}
module.exports = { data, html, write, open };
