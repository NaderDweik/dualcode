'use strict';
// `dualcode update`: replaces the installed binary with the newest release from GitHub, after checking its SHA-256.
const fs = require('node:fs'), crypto = require('node:crypto'), zlib = require('node:zlib'), { spawnSync } = require('node:child_process');

// The smallest file this machine can unpack: .xz needs the xz tool, .gz is built in, the raw binary is the fallback.
const hasXz = () => { try { return spawnSync('xz', ['--version'], { stdio: 'ignore' }).status === 0; } catch { return false; } };
function pick(assets, name, xz = hasXz()) {
  for (const ext of [...(xz ? ['.xz'] : []), '.gz', '']) { const a = assets.find(x => x.name === name + ext); if (a) return { asset: a, ext }; }
  return null;
}
function unpack(bytes, ext) {
  if (ext === '.gz') return zlib.gunzipSync(bytes);
  if (ext === '.xz') { const r = spawnSync('xz', ['-dc'], { input: bytes, maxBuffer: 1 << 30 }); if (r.status !== 0) throw new Error('Could not unpack the download with xz.'); return r.stdout; }
  return bytes;
}

const REPO = 'NaderDweik/dualcode';
const HEADERS = { 'user-agent': 'dualcode-cli', accept: 'application/vnd.github+json' };

function assetName(platform = process.platform, arch = process.arch) {
  const os = { linux: 'linux', darwin: 'darwin', win32: 'windows' }[platform], cpu = { x64: 'x64', arm64: 'arm64' }[arch];
  return os && cpu ? 'dualcode-' + os + '-' + cpu + (platform === 'win32' ? '.exe' : '') : null;
}

// True when version a is newer than b (plain x.y.z).
function newer(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0; }
  return false;
}

async function update({ current, exe = process.execPath, platform = process.platform, arch = process.arch, fetch = globalThis.fetch, say = () => {} }) {
  const res = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', { headers: HEADERS });
  if (!res.ok) throw new Error('GitHub answered ' + res.status + ' when checking for updates.');
  const rel = await res.json();
  const latest = String(rel.tag_name || '').replace(/^v/, '');
  if (!newer(latest, current)) return { updated: false, message: 'DualCode ' + current + ' is the newest version.' };
  const name = assetName(platform, arch);
  const found = name && pick(rel.assets || [], name), asset = found && found.asset, sums = (rel.assets || []).find(a => a.name === 'SHA256SUMS');
  if (!name || !asset) return { updated: false, message: 'Version ' + latest + ' has no build for ' + platform + '-' + arch + ' yet.' };
  if (!sums) throw new Error('Version ' + latest + ' has no SHA256SUMS file, so the download cannot be checked.');
  say('Downloading DualCode ' + latest + '…');
  const want = (await (await fetch(sums.browser_download_url, { headers: HEADERS })).text()).split('\n')
    .map(l => l.trim().split(/\s+\*?/)).find(([, f]) => f === asset.name)?.[0];
  const bin = await fetch(asset.browser_download_url, { headers: HEADERS });
  if (!bin.ok) throw new Error('Download failed: ' + bin.status);
  const packed = Buffer.from(await bin.arrayBuffer());
  const got = crypto.createHash('sha256').update(packed).digest('hex');
  if (!want || want.toLowerCase() !== got) throw new Error('The download does not match its SHA-256 checksum. Nothing was changed.');
  const bytes = unpack(packed, found.ext);
  const next = exe + '.new';
  fs.writeFileSync(next, bytes, { mode: 0o755 });
  // A running program can be renamed but not overwritten on Windows: move it aside first.
  if (platform === 'win32') { fs.rmSync(exe + '.old', { force: true }); fs.renameSync(exe, exe + '.old'); }
  fs.renameSync(next, exe);
  return { updated: true, message: 'Updated DualCode ' + current + ' → ' + latest + '.' };
}

module.exports = { update, assetName, newer, pick, unpack, REPO };
