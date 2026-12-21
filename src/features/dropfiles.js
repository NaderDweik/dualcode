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

// URI strings from text/uri-list or VS Code's own drag data; comments and duplicates dropped.
function uris(list) {
  const out = [];
  for (const raw of [].concat(list || [])) for (const line of String(raw).split(/\r?\n/)) {
    const s = line.trim();
    if (s && !s.startsWith('#') && /^[a-z][a-z0-9+.-]*:/i.test(s) && !out.includes(s)) out.push(s);
  }
  return out.slice(0, MAX);
}

async function describe(vscode, s) {
  const uri = vscode.Uri.parse(s, true);
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  let dir = false;
  try { dir = ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0; } catch { return null; }
  const rel = folder ? vscode.workspace.asRelativePath(uri, false).split('\\').join('/') : '';
  return { rel, abs: uri.scheme === 'file' ? uri.fsPath : uri.toString(), inside: !!folder && !!rel && rel !== uri.fsPath, dir };
}

const messages = {
  'drop:files': async (m, ctx) => {
    const list = uris(m.uris);
    if (!list.length) { ctx.post('drop:insert', { text: '', note: 'Drag files from the Explorer or your file manager.' }); return; }
    const parts = [];
    for (const s of list) { try { const d = await describe(ctx.vscode, s); const t = d && token(d); if (t) parts.push(t); } catch {} }
    ctx.post('drop:insert', { text: parts.join(' '), note: parts.length ? '' : 'Those items could not be read.' });
  }
};

module.exports = { token, uris, messages, MAX };
