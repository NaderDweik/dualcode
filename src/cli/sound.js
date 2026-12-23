'use strict';
// Opt-in sound pack. Three tiny cues, synthesised here (no audio files ship): `done` is a soft two-note bell,
// `blocked` a single low knock, `error` a falling minor third. They are written once as WAV into the DualCode
// folder and played detached through whatever player the OS has, so a missing player is silent, never an error.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const RATE = 22050;
// Each cue: notes as [Hz, start s, length s, gain]. Bell partials (x2, x3) give the tones a struck, not beeped, colour.
const CUES = {
  done: [[1046.5, 0, 0.55, 0.32], [1568, 0.09, 0.7, 0.28]],
  blocked: [[392, 0, 0.32, 0.36]],
  error: [[659.3, 0, 0.22, 0.3], [554.4, 0.14, 0.42, 0.3]],
};

function samples(notes) {
  const len = Math.ceil(RATE * Math.max(...notes.map(n => n[1] + n[2])));
  const out = new Float32Array(len);
  for (const [hz, at, dur, gain] of notes) {
    const s0 = Math.floor(at * RATE), n = Math.floor(dur * RATE);
    for (let i = 0; i < n && s0 + i < len; i++) {
      const t = i / RATE, env = Math.min(1, t / 0.004) * Math.exp(-t * 7 / dur);
      const w = Math.sin(2 * Math.PI * hz * t) + 0.35 * Math.sin(4 * Math.PI * hz * t) * Math.exp(-t * 9) + 0.12 * Math.sin(6 * Math.PI * hz * t) * Math.exp(-t * 14);
      out[s0 + i] += w * env * gain;
    }
  }
  return out;
}

// 16-bit mono PCM WAV.
function wav(notes) {
  const s = samples(notes), b = Buffer.alloc(44 + s.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + s.length * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(s.length * 2, 40);
  for (let i = 0; i < s.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s[i])) * 32767), 44 + i * 2);
  return b;
}

function onPath(cmd, env = process.env) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  return (env.PATH || '').split(path.delimiter).some(d => d && exts.some(e => { try { fs.accessSync(path.join(d, cmd + e), fs.constants.X_OK); return true; } catch { return false; } }));
}

// The first player that exists, as [command, args-before-file].
function player(platform = process.platform, has = onPath) {
  if (platform === 'darwin') return ['afplay', []];
  if (platform === 'win32') return ['powershell', ['-NoProfile', '-c', '(New-Object Media.SoundPlayer $args[0]).PlaySync()']];
  for (const p of [['paplay', []], ['pw-play', []], ['aplay', ['-q']]]) if (has(p[0])) return p;
  return null;
}

const enabled = store => !!store?.get?.('cli.sound', false);
let last = 0;

function play(kind, { store, dir, force } = {}) {
  if (!CUES[kind] || (!force && !enabled(store)) || !process.stdout.isTTY && !force) return false;
  if (Date.now() - last < 1200) return false;
  const pl = player(); if (!pl || !dir) return false;
  last = Date.now();
  try {
    const file = path.join(dir, 'sounds', `${kind}.wav`);
    if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, wav(CUES[kind])); }
    const child = spawn(pl[0], [...pl[1], file], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {}); child.unref();
    return true;
  } catch { return false; }
}

// /sound [on|off|test]
function run(ctx, arg) {
  const a = (arg || '').trim().toLowerCase(), c = ctx.c, on = enabled(ctx.store);
  if (a === 'on' || a === 'off') {
    ctx.store?.update?.('cli.sound', a === 'on');
    if (a === 'on') play('done', { dir: ctx.dir, force: true });
    return ctx.print(`  ${c.gray('Sound')} ${a === 'on' ? c.green('on') : c.gray('off')}${a === 'on' ? c.gray(' · a bell when a run finishes, a knock when one is blocked') : ''}`);
  }
  if (a === 'test') {
    if (!player()) return ctx.print(`  ${c.gray('No audio player found (paplay, pw-play or aplay).')}`);
    let i = 0; for (const k of ['done', 'blocked', 'error']) setTimeout(() => { last = 0; play(k, { dir: ctx.dir, force: true }); }, 900 * i++);
    return ctx.print(`  ${c.gray('done · blocked · error')}`);
  }
  ctx.print(`  ${c.gray('Sound is')} ${on ? c.green('on') : c.gray('off')}${c.gray(' · /sound on, /sound off, /sound test')}`);
}

module.exports = { CUES, wav, player, play, enabled, run };
