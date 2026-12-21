'use strict';
// Files dropped on the task box become @ mentions (their content is attached) when they are in this folder.
// Anything else (outside the folder, binary, a name with spaces) is inserted as a quoted path the model can open.

const MAX = 20;
const BINARY = /\.(?:png|jpe?g|gif|webp|bmp|ico|svg|pdf|zip|gz|tgz|tar|7z|exe|dll|so|dylib|bin|woff2?|ttf|otf|mp[34]|mov|wav)$/i;

// One dropped item → the text to insert. { rel, abs, inside, dir }
function token({ rel, abs, inside, dir }) {
  const p = inside ? rel : abs;
  if (!p) return '';
  if (inside && !/\s|@/.test(rel) && (dir || !BINARY.test(rel))) return '@' + rel + (dir && !rel.endsWith('/') ? '/' : '');
  return '`' + p + '`';
}

// URI strings from text/uri-list, VS Code's own drag data or plain absolute paths; comments and duplicates dropped.
function uris(list) {
  const out = [];
  for (const raw of [].concat(list || [])) for (const line of String(raw).split(/\r?\n/)) {
    let s = line.trim();
    if (/^(?:\/|[a-zA-Z]:[\\/])/.test(s)) s = 'file://' + (s.startsWith('/') ? '' : '/') + encodeURI(s.split('\\').join('/'));
    if (s && !s.startsWith('#') && /^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !out.includes(s)) out.push(s);
  }
  return out.slice(0, MAX);
}

// Dropped content with no path is saved under .dualcode/drops so it can be attached like any file.
const safeName = n => String(n || 'dropped').replace(/[^\w.-]+/g, '_').replace(/^\.+/, '').slice(0, 80) || 'dropped';

async function describe(vscode, s) {
  const uri = vscode.Uri.parse(s, true);
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  let dir = false;
  try { dir = ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0; } catch { return null; }
  const rel = folder ? vscode.workspace.asRelativePath(uri, false).split('\\').join('/') : '';
  return { rel, abs: uri.scheme === 'file' ? uri.fsPath : uri.toString(), inside: !!folder && !!rel && rel !== uri.fsPath, dir };
}

const base = p => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop();

// Dropped items as chips: { token, label, title }. The token is what the task text gets on send.
async function attach(vscode, m, root) {
  const parts = [];
  for (const s of uris(m.uris)) { try { const d = await describe(vscode, s); const t = d && token(d); if (t) parts.push({ token: t, label: base(d.inside ? d.rel : d.abs) + (d.dir ? '/' : ''), title: d.inside ? d.rel : d.abs }); } catch {} }
  const fs = require('node:fs/promises'), path = require('node:path');
  for (const f of [].concat(m.files || []).slice(0, 5)) {
    if (f.tooBig || typeof f.text !== 'string' || !root) continue;
    const rel = '.dualcode/drops/' + safeName(f.name);
    await fs.mkdir(path.join(root, '.dualcode/drops'), { recursive: true });
    await fs.writeFile(path.join(root, rel), f.text);
    parts.push({ token: '@' + rel, label: f.name, title: 'Dropped file, saved as ' + rel });
  }
  return parts;
}

const messages = {
  'drop:files': async (m, ctx) => {
    const items = await attach(ctx.vscode, m, ctx.root());
    const kinds = [].concat(m.types || []).join(', ') || 'none';
    ctx.post('drop:insert', { items, note: items.length ? '' : 'Nothing to attach came through (drag data: ' + kinds + '). Right-click the file in the Explorer and pick Add to DualCode Task.' });
  }
};

// Explorer → right-click → Add to DualCode Task, with multi-select.
async function addFiles(vscode, uri, all) {
  const list = (all?.length ? all : [uri || vscode.window.activeTextEditor?.document.uri]).filter(Boolean).map(u => u.toString());
  return attach(vscode, { uris: list });
}

module.exports = { token, uris, messages, addFiles, safeName, MAX };
