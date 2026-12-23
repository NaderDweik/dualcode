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

// Releases are mirrored on Cloudflare (much faster than GitHub's downloads in many places), split into 20 MB parts:
// VERSION, SHA256SUMS and FILES ("name size parts" per line). GitHub stays the fallback.
const MIRROR = process.env.DUALCODE_MIRROR || 'https://naderdweik-dualcode.pages.dev';
const timeout = ms => (AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);

async function fromMirror(fetch) {
  try {
    const get = async f => { const r = await fetch(MIRROR + '/' + f, { signal: timeout(5000) }); if (!r.ok) throw new Error(f); return String(await r.text()); };
    const latest = (await get('VERSION')).trim(), files = await get('FILES');
    if (!/^\d+\.\d+\.\d+$/.test(latest)) return null;
    const assets = files.split('\n').map(l => l.trim().split(/\s+/)).filter(x => x.length === 3).map(([name, size, n]) =>
      ({ name, size: Number(size), urls: Array.from({ length: Number(n) }, (_, i) => MIRROR + '/v' + latest + '/' + name + '.part' + String(i).padStart(2, '0')) }));
    return assets.length ? { from: 'mirror', latest, assets, sums: MIRROR + '/SHA256SUMS' } : null;
  } catch { return null; }
}

async function fromGitHub(fetch) {
  const res = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', { headers: HEADERS });
  if (!res.ok) throw new Error('GitHub answered ' + res.status + ' when checking for updates.');
  const rel = await res.json(), sums = (rel.assets || []).find(a => a.name === 'SHA256SUMS');
  return { from: 'github', latest: String(rel.tag_name || '').replace(/^v/, ''), assets: (rel.assets || []).map(a => ({ name: a.name, size: a.size, urls: [a.browser_download_url] })), sums: sums && sums.browser_download_url };
}

// Streams the URLs one after another into one buffer, reporting progress over the whole file.
async function download(fetch, urls, total, progress) {
  const parts = []; let got = 0;
  for (const url of urls) {
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) throw new Error('Download failed: ' + res.status);
    if (!total && urls.length === 1) total = Number(res.headers?.get?.('content-length')) || 0;
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength)); got += value.length; progress(got, total); }
    } else { const b = Buffer.from(await res.arrayBuffer()); parts.push(b); got += b.length; progress(got, total || got); }
  }
  progress(got, total || got, true);
  return Buffer.concat(parts);
}

async function update({ current, exe = process.execPath, platform = process.platform, arch = process.arch, fetch = globalThis.fetch, say = () => {}, progress = () => {}, mirror = true }) {
  const name = assetName(platform, arch);
  let rel = (mirror && await fromMirror(fetch)) || await fromGitHub(fetch);
  // The mirror can lag a release by a few minutes: when GitHub has something newer, use GitHub.
  if (rel.from === 'mirror') { try { const gh = await fromGitHub(fetch); if (newer(gh.latest, rel.latest)) rel = gh; } catch {} }
  const latest = rel.latest;
  if (!newer(latest, current)) return { updated: false, message: 'DualCode ' + current + ' is the newest version.' };
  const found = name && pick(rel.assets, name), asset = found && found.asset;
  if (!name || !asset) return { updated: false, message: 'Version ' + latest + ' has no build for ' + platform + '-' + arch + ' yet.' };
  if (!rel.sums) throw new Error('Version ' + latest + ' has no SHA256SUMS file, so the download cannot be checked.');
  say('Downloading DualCode ' + latest + '…');
  const want = (await (await fetch(rel.sums, { headers: HEADERS })).text()).split('\n')
    .map(l => l.trim().split(/\s+\*?/)).find(([, f]) => f === asset.name)?.[0];
  let packed;
  try { packed = await download(fetch, asset.urls, asset.size, progress); }
  catch (e) {
    if (rel.from !== 'mirror') throw e;
    say('The fast mirror failed, trying GitHub…');
    const gh = await fromGitHub(fetch), alt = pick(gh.assets, name);
    if (!alt) throw e;
    packed = await download(fetch, alt.asset.urls, alt.asset.size, progress);
  }
  const got = crypto.createHash('sha256').update(packed).digest('hex');
  if (!want || want.toLowerCase() !== got) throw new Error('The download does not match its SHA-256 checksum. Nothing was changed.');
  if (found.ext) say('Checksum OK · unpacking…');
  const bytes = unpack(packed, found.ext);
  const next = exe + '.new';
  fs.writeFileSync(next, bytes, { mode: 0o755 });
  // A running program can be renamed but not overwritten on Windows: move it aside first.
  if (platform === 'win32') { fs.rmSync(exe + '.old', { force: true }); fs.renameSync(exe, exe + '.old'); }
  fs.renameSync(next, exe);
  return { updated: true, message: 'Updated DualCode ' + current + ' → ' + latest + '.' };
}

// One line of download progress: spinner, a smooth bar (eighths of a cell), size, speed and time left.
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏', EIGHTHS = ' ▏▎▍▌▋▊▉█';
const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
function progressLine({ got, total, ms, tick = 0, width = 24, paint = (rgb, s) => s, dim = s => s }) {
  const f = total ? Math.min(1, got / total) : 0, cells = f * width, full = Math.floor(cells);
  const lead = full < width ? EIGHTHS[Math.round((cells - full) * 8)].trim() : '';
  const a = [135, 175, 255], b = [94, 214, 140];
  let bar = '';
  for (let i = 0; i < full; i++) { const t = width < 2 ? 1 : i / (width - 1); bar += paint(a.map((v, k) => Math.round(v + (b[k] - v) * t)), '█'); }
  if (lead) bar += paint(a, lead);
  bar += dim('░'.repeat(Math.max(0, width - full - (lead ? 1 : 0))));
  const rate = ms > 0 ? got / (ms / 1000) : 0, left = rate > 0 && total ? Math.max(0, Math.ceil((total - got) / rate)) : null;
  const eta = left == null ? '' : left >= 60 ? Math.floor(left / 60) + 'm ' + (left % 60) + 's left' : left + 's left';
  return paint(a, SPIN[tick % SPIN.length]) + ' ' + bar + ' ' + String(Math.round(f * 100)).padStart(3) + '%  ' +
    dim(mb(got) + (total ? ' / ' + mb(total) : '') + ' MB' + (rate ? ' · ' + mb(rate) + ' MB/s' : '') + (eta ? ' · ' + eta : ''));
}

// Asks GitHub for the newest release at most every 6 hours; resolves to its version when it is newer, else ''.
async function check({ current, store, fetch = globalThis.fetch, now = Date.now(), every = 6 * 3600e3 }) {
  const KEY = 'cli.update', seen = store?.get?.(KEY);
  let latest = seen && now - seen.at < every ? seen.latest : '';
  if (!latest) {
    try { const r = await fetch(MIRROR + '/VERSION', { signal: timeout(4000) }); if (r.ok) latest = String(await r.text()).trim(); } catch {}
    if (!/^\d+\.\d+\.\d+$/.test(latest)) {
      const res = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', { headers: HEADERS, signal: timeout(4000) });
      if (!res.ok) return '';
      latest = String((await res.json()).tag_name || '').replace(/^v/, '');
    }
    await store?.update?.(KEY, { at: now, latest });
  }
  return latest && newer(latest, current) ? latest : '';
}

// Draws progressLine in place on a terminal stream; say() prints a line above it, done() ends it.
function drawer({ stream, c, cap, live = !!stream.isTTY }) {
  const fx = require('./fx'), t0 = Date.now(); let last = 0, tick = 0, drawn = false;
  if (live) stream.write('\x1b[?25l');
  return {
    progress(got, total, end) {
      if (!live) return;
      const now = Date.now(); if (!end && now - last < 70) return; last = now;
      const width = Math.max(10, Math.min(30, (stream.columns || 80) - 50));
      stream.write('\r\x1b[2K  ' + progressLine({ got, total, ms: now - t0, tick: tick++, width, paint: (rgb, s) => fx.paint(cap, rgb, s), dim: c.gray })); drawn = true;
      if (end) { stream.write('\r\x1b[2K  ' + c.green('✔') + ' Downloaded ' + (got / 1048576).toFixed(0) + ' MB in ' + Math.max(1, Math.round((now - t0) / 1000)) + 's\n'); drawn = false; }
    },
    say(m) { if (drawn) { stream.write('\r\x1b[2K'); drawn = false; } stream.write(c.gray(m) + '\n'); },
    done() { if (live) stream.write((drawn ? '\n' : '') + '\x1b[?25h'); }
  };
}

module.exports = { MIRROR, fromMirror, check, drawer, progressLine, update, assetName, newer, pick, unpack, REPO };
