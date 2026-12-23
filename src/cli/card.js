'use strict';
// A short markdown card for the last task: paste it into a PR, an issue or a chat. Plus the README badge and the
// clipboard helper both use.
const cp = require('node:child_process');

function copy(text) {
  const tries = process.platform === 'darwin' ? [['pbcopy', []]] : process.platform === 'win32' ? [['clip.exe', []]]
    : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]];
  if (process.platform === 'linux' && /microsoft/i.test(require('node:os').release())) tries.unshift(['clip.exe', []]);
  for (const [bin, args] of tries) {
    try { const r = cp.spawnSync(bin, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'], timeout: 3000 }); if (!r.error && r.status === 0) return true; } catch {}
  }
  return false;
}

// entries: the run log. Returns markdown, or '' when there is no finished task.
function card(entries) {
  const at = entries.map(e => e.kind).lastIndexOf('result');
  if (at < 0) return '';
  const r = entries[at];
  let ask = ''; for (let i = at; i >= 0; i--) if (entries[i].kind === 'user' && !entries[i].quick) { ask = entries[i].text || ''; break; }
  const files = r.files || [], rep = r.report || {}, pk = rep.packages || r.workflow?.packages || [];
  const tok = entries.slice(0, at + 1).reverse().find(e => e.kind === 'usage' || e.tokens)?.tokens;
  const lines = ['### ' + (ask.split('\n')[0].slice(0, 120) || 'DualCode task'), ''];
  const summary = String(r.text || '').split('\n').filter(Boolean).slice(0, 6).join('\n');
  if (summary) lines.push(summary, '');
  if (files.length) lines.push('**Changed** (' + files.length + ' file' + (files.length === 1 ? '' : 's') + ')', ...files.slice(0, 20).map(f => '- `' + f.path + '`' + (f.added || f.removed ? ' +' + (f.added || 0) + ' −' + (f.removed || 0) : '')), ...(files.length > 20 ? ['- … ' + (files.length - 20) + ' more'] : []), '');
  const checks = pk.filter(p => p.checkCommand || p.check).map(p => '- ' + (p.verified === false ? '✗' : '✓') + ' ' + (p.checkCommand || p.check));
  if (checks.length) lines.push('**Checks**', ...checks.slice(0, 8), '');
  if (rep.confidence?.text) lines.push('**Confidence:** ' + rep.confidence.text, '');
  const by = [...new Set(pk.map(p => p.by).filter(Boolean))];
  lines.push('<sub>Built with [DualCode](https://github.com/NaderDweik/dualcode)' + (by.length ? ' · ' + by.join(', ') : '') + (tok ? ' · ' + Math.round(tok / 1000) + 'k tokens' : '') + '</sub>');
  return lines.join('\n');
}

const BADGE = '[![Built with DualCode](https://img.shields.io/badge/built%20with-DualCode-7c5cff?style=flat-square)](https://github.com/NaderDweik/dualcode)';
module.exports = { card, copy, BADGE };
