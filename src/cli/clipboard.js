'use strict';
// The system clipboard, for Ctrl+V in the input box and for /copy, /card and /badge. Uses the platform's own tool:
// wl-copy/wl-paste (Wayland), xclip or xsel (X11), pbcopy/pbpaste (macOS), clip.exe/PowerShell (Windows, WSL).
const cp = require('node:child_process');
const os = require('node:os');

const wsl = () => process.platform === 'linux' && /microsoft/i.test(os.release());
const run = (bin, args, opts = {}) => { try { const r = cp.spawnSync(bin, args, { timeout: 3000, maxBuffer: 64 << 20, ...opts }); return r.error || r.status !== 0 ? null : r; } catch { return null; } };

function copy(text) {
  const tries = process.platform === 'darwin' ? [['pbcopy', []]] : process.platform === 'win32' || wsl() ? [['clip.exe', []]]
    : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]];
  return tries.some(([bin, args]) => !!run(bin, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'] }));
}

// → { text } or { image: Buffer, type } or null.
function read() {
  if (process.platform === 'darwin') { const r = run('pbpaste', []); return r ? { text: String(r.stdout) } : null; }
  if (process.platform === 'win32' || wsl()) { const r = run('powershell.exe', ['-NoProfile', '-Command', 'Get-Clipboard -Raw']); return r ? { text: String(r.stdout).replace(/\r\n/g, '\n').replace(/\n$/, '') } : null; }
  if (process.env.WAYLAND_DISPLAY) {
    const types = run('wl-paste', ['--list-types']);
    const list = types ? String(types.stdout).split('\n') : [];
    const img = list.find(t => /^image\/(png|jpeg|gif|webp)$/.test(t));
    if (img && !list.some(t => /^text\/plain/.test(t))) { const r = run('wl-paste', ['--no-newline', '--type', img]); if (r) return { image: r.stdout, type: img }; }
    const r = run('wl-paste', ['--no-newline']); if (r) return { text: String(r.stdout) };
  }
  for (const [bin, args] of [['xclip', ['-selection', 'clipboard', '-o']], ['xsel', ['--clipboard', '--output']]]) { const r = run(bin, args); if (r) return { text: String(r.stdout) }; }
  return null;
}

// Ctrl+V: the clipboard as text to insert. An image is saved under .dualcode/out/ and pasted as an @ mention.
function pasteText(cwd = process.cwd(), now = Date.now()) {
  const got = read();
  if (!got) return '';
  if (got.text !== undefined) return got.text;
  const fs = require('node:fs'), path = require('node:path');
  const dir = path.join(cwd, '.dualcode', 'out');
  const file = path.join(dir, 'paste-' + new Date(now).toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.' + got.type.split('/')[1].replace('jpeg', 'jpg'));
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, got.image); return '@' + path.relative(cwd, file) + ' '; } catch { return ''; }
}
module.exports = { copy, read, pasteText };
