'use strict';
// /voice: hold Space in an empty input box and talk; let go and the words land in the box, to edit before Enter.
// A tap instead of a hold records until the next Space or Enter (for terminals that do not repeat keys). Esc cancels.
// Sound comes from the system recorder (arecord, parecord, pw-record, sox or ffmpeg) as raw 16 kHz mono PCM; the
// speech is turned into text by whisper.cpp on this machine, so no audio leaves it and nothing is billed.
const cp = require('node:child_process'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');

const RATE = 16000;
const EXTRA_DIRS = ['/home/linuxbrew/.linuxbrew/bin', '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin')];
function which(bin, env = process.env) {
  for (const d of [...String(env.PATH || '').split(path.delimiter), ...EXTRA_DIRS]) {
    if (!d) continue;
    const f = path.join(d, bin);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch {}
  }
  return '';
}

// Each recorder writes signed 16-bit little-endian mono PCM at 16 kHz to stdout.
function recorders(platform = process.platform) {
  const ff = platform === 'darwin' ? ['-loglevel', 'quiet', '-f', 'avfoundation', '-i', ':0', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-']
    : ['-loglevel', 'quiet', '-f', 'pulse', '-i', 'default', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'];
  const list = [
    ['arecord', ['-q', '-f', 'S16_LE', '-r', String(RATE), '-c', '1', '-t', 'raw', '-']],
    ['parecord', ['--raw', '--format=s16le', '--rate=' + RATE, '--channels=1']],
    ['pw-record', ['--rate', String(RATE), '--channels', '1', '--format', 's16', '-']],
    ['rec', ['-q', '-t', 'raw', '-r', String(RATE), '-c', '1', '-b', '16', '-e', 'signed-integer', '-']],
    ['ffmpeg', ff]
  ];
  return platform === 'darwin' ? [list[3], list[4]] : list;
}

const MODEL_NAME = 'ggml-base.bin';
const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/' + MODEL_NAME;
const MODEL_MB = 142;
// Silero voice detection (under 1 MB): whisper then only hears speech, so room noise does not turn into made-up words.
const VAD_NAME = 'ggml-silero-v5.1.2.bin';
const VAD_URL = 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/' + VAD_NAME;
const modelDir = home => path.join(home, 'voice');

// What is there: { recorder: [bin, args] | null, whisper: path, model: path, missing: [...] }.
function status({ home, setting = {}, env = process.env, platform = process.platform } = {}) {
  let recorder = null;
  for (const [bin, args] of recorders(platform)) { const p = which(bin, env); if (p) { recorder = [p, args]; break; } }
  const whisper = setting.whisper && fs.existsSync(setting.whisper) ? setting.whisper : which('whisper-cli', env) || which('whisper-cpp', env);
  const own = path.join(modelDir(home), MODEL_NAME);
  const model = setting.model && fs.existsSync(setting.model) ? setting.model : fs.existsSync(own) ? own : '';
  const missing = [!recorder && 'recorder', !whisper && 'whisper', !model && 'model'].filter(Boolean);
  const vadPath = path.join(modelDir(home), VAD_NAME), vad = fs.existsSync(vadPath) ? vadPath : '';
  const server = whisper ? [path.join(path.dirname(whisper), 'whisper-server'), which('whisper-server', env)].find(f => f && fs.existsSync(f)) || '' : '';
  return { recorder, whisper, model, missing, modelPath: own, vad, vadPath, server };
}

// Starts recording. → { level() 0..1, ms(), stop() → Promise<Buffer>, cancel() } or { error }.
function record(recorder, { spawn = cp.spawn, now = Date.now } = {}) {
  if (!recorder) return { error: 'No sound recorder found (arecord, parecord, pw-record, sox or ffmpeg).' };
  let child;
  try { child = spawn(recorder[0], recorder[1], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return { error: 'The recorder did not start: ' + e.message }; }
  const chunks = [], t0 = now();
  let level = 0, peak = 0, floor = 1, failed = '', closed = false;
  const done = new Promise(res => { child.on('close', () => { closed = true; res(); }); child.on('error', e => { failed = e.message; closed = true; res(); }); });
  child.stdout.on('data', d => {
    chunks.push(d);
    // Loudness of the latest chunk (RMS), eased so the meter moves smoothly.
    let sum = 0, n = 0;
    for (let i = 0; i + 1 < d.length; i += 2) { const v = d.readInt16LE(i) / 32768; sum += v * v; n++; }
    const rms = n ? Math.sqrt(sum / n) : 0;
    level = level * 0.6 + Math.min(1, rms * 6) * 0.4;
    if (n) { peak = Math.max(peak, rms); floor = Math.min(floor, rms); }
  });
  const end = sig => { if (!closed) { try { child.kill(sig); } catch {} setTimeout(() => { if (!closed) try { child.kill('SIGKILL'); } catch {} }, 800).unref?.(); } return done; };
  return {
    level: () => level, ms: () => now() - t0, failed: () => failed,
    // What has been heard so far, for the live words while you talk.
    pcm: () => { const b = Buffer.concat(chunks); return b.length % 2 ? b.subarray(0, b.length - 1) : b; },
    // Speech rises well above the room's quietest moment; steady hum or silence does not.
    heard: () => peak > 0.012 && (peak > floor * 4 || peak > 0.06),
    stop: async () => { await end('SIGINT'); const pcm = Buffer.concat(chunks); return pcm.length % 2 ? pcm.subarray(0, pcm.length - 1) : pcm; },
    cancel: () => { end('SIGKILL'); }
  };
}

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// whisper.cpp prints one line per segment; markers like [BLANK_AUDIO] or (music) are not words.
function clean(out) {
  return String(out || '').split('\n').map(l => l.replace(/^\s*\[[\d:.,\s>-]+\]\s*/, '')).join(' ')
    .replace(/\[[A-Z_ ]+\]|\((?:music|silence|inaudible|blank audio)[^)]*\)|\*[^*]{0,30}\*/gi, ' ').replace(/\s+/g, ' ').trim();
}

// → { text, lang } or { error }. lang comes back detected, so the next pass of the same recording skips detection
// (half the time of each pass).
// → { text } or { error }. lang: 'auto' (detects English, Arabic and the rest) or a code like 'en'.
// The CPU path is the default: on laptop GPUs (Vulkan on integrated graphics) whisper.cpp was slower, 1.7 s against 4.9 s.
function transcribe(pcm, { whisper, model, vad = '', lang = 'auto', gpu = false, threads = Math.max(1, Math.min(8, os.cpus().length - 1)), execFile = cp.execFile, signal } = {}) {
  if (pcm.length < RATE * 2 * 0.3) return Promise.resolve({ error: 'Too short to hear anything. Hold Space while you talk.' });
  // whisper.cpp reads a 30 s window however short the clip; a window sized to the clip (50 frames a second, plus room)
  // is about 5 times faster: 0.6 s instead of 3.2 s for a 4 s sentence, with the same words. Below 512 it stalls.
  const ctx = audioCtx(pcm);
  const file = path.join(os.tmpdir(), 'dualcode-voice-' + process.pid + '-' + Date.now() + '.wav');
  fs.writeFileSync(file, wav(pcm), { mode: 0o600 });
  return new Promise(res => {
    const child = execFile(whisper, ['-m', model, '-f', file, '-nt', ...(lang === 'auto' ? [] : ['-np']), '-l', lang, '-t', String(threads), '-ac', String(ctx), ...(gpu ? [] : ['-ng']), ...(vad ? ['--vad', '-vm', vad] : [])], { timeout: 120000, maxBuffer: 4 << 20 }, (err, out, errOut) => {
      try { fs.unlinkSync(file); } catch {}
      if (signal?.aborted) return res({ error: 'cancelled' });
      const text = clean(out);
      if (err && !text) return res({ error: 'whisper.cpp failed: ' + String(err.message || err).split('\n')[0] });
      const found = lang === 'auto' && /auto-detected language: ([a-z]{2,3})/.exec(String(errOut || ''));
      res(text ? { text, lang: found ? found[1] : lang } : { error: 'No words heard. Check the microphone, then try again.' });
    });
    signal?.addEventListener('abort', () => { try { child.kill('SIGKILL'); } catch {} }, { once: true });
  });
}

const audioCtx = pcm => { const secs = pcm.length / (RATE * 2); return secs < 27 ? Math.min(1500, Math.max(512, Math.ceil((secs * 50 + 128) / 64) * 64)) : 0; };
const LANGS = { english: 'en', arabic: 'ar', french: 'fr', spanish: 'es', german: 'de', turkish: 'tr', italian: 'it', portuguese: 'pt', russian: 'ru', chinese: 'zh', japanese: 'ja', korean: 'ko', hindi: 'hi', urdu: 'ur', persian: 'fa', hebrew: 'he', dutch: 'nl' };

// The live words need a pass every few hundred milliseconds. Starting whisper-cli each time reloads the model, so
// whisper-server keeps it loaded on a private socket while voice is in use: 0.3 s a pass instead of 1.2 s.
// → { ready: Promise<boolean>, transcribe(pcm, { lang, signal }) → { text, lang } | { error }, stop() }
function server({ bin, model, vad, gpu = false, threads = Math.max(1, Math.min(8, os.cpus().length - 1)), spawn = cp.spawn, http = require('node:http') } = {}) {
  const sock = path.join(os.tmpdir(), 'dualcode-voice-' + process.pid + '-' + Math.random().toString(36).slice(2, 8) + '.sock');
  const args = ['-m', model, '--host', sock, '-t', String(threads), '-l', 'auto', ...(gpu ? [] : ['-ng']), ...(vad ? ['--vad', '-vm', vad] : [])];
  let child, dead = false, up = false;
  try { child = spawn(bin, args, { stdio: 'ignore' }); } catch { dead = true; }
  const stop = () => { dead = true; try { child?.kill('SIGKILL'); } catch {} try { fs.unlinkSync(sock); } catch {} };
  child?.on('exit', () => { dead = true; try { fs.unlinkSync(sock); } catch {} });
  child?.on('error', () => { dead = true; });
  process.once('exit', stop);
  const ping = () => new Promise(res => { const q = http.request({ socketPath: sock, path: '/', method: 'GET', timeout: 400 }, r => { r.resume(); res(true); }); q.on('error', () => res(false)); q.on('timeout', () => { q.destroy(); res(false); }); q.end(); });
  const ready = (async () => { for (let i = 0; i < 100 && !dead; i++) { if (fs.existsSync(sock) && await ping()) return (up = true); await new Promise(r => setTimeout(r, 100)); } return false; })();
  function transcribe(pcm, { lang = 'auto', signal } = {}) {
    if (dead) return Promise.resolve({ error: 'server' });
    const b = '----dualcode' + Date.now().toString(36), parts = [];
    const field = (k, v) => parts.push(Buffer.from('--' + b + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + v + '\r\n'));
    field('response_format', 'verbose_json'); field('language', lang); field('audio_ctx', String(audioCtx(pcm))); field('no_timestamps', 'true');
    parts.push(Buffer.from('--' + b + '\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n'), wav(pcm), Buffer.from('\r\n--' + b + '--\r\n'));
    const body = Buffer.concat(parts);
    return new Promise(res => {
      const q = http.request({ socketPath: sock, path: '/inference', method: 'POST', timeout: 60000, headers: { 'Content-Type': 'multipart/form-data; boundary=' + b, 'Content-Length': body.length } }, r => {
        const got = []; r.on('data', d => got.push(d));
        r.on('end', () => {
          let j = {}; try { j = JSON.parse(Buffer.concat(got).toString()); } catch {}
          if (j.error || r.statusCode !== 200) return res({ error: 'server' });
          const text = clean(j.text), l = String(j.language || j.detected_language || '').toLowerCase();
          res(text ? { text, lang: LANGS[l] || (l.length <= 3 ? l : lang) } : { error: 'No words heard. Check the microphone, then try again.' });
        });
      });
      q.on('error', () => res({ error: signal?.aborted ? 'cancelled' : 'server' }));
      q.on('timeout', () => { q.destroy(); res({ error: 'server' }); });
      signal?.addEventListener('abort', () => q.destroy(), { once: true });
      q.end(body);
    });
  }
  return { ready, transcribe, stop, alive: () => !dead, isReady: () => up && !dead, sock };
}

// Downloads the speech model with progress, following redirects; writes to a .part file first.
function download(url, file, { onProgress = () => {}, get = require('node:https').get } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return new Promise((res, rej) => {
    const go = (u, hops) => get(u, { headers: { 'User-Agent': 'DualCode' } }, r => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && hops < 6) { r.resume(); return go(new URL(r.headers.location, u).toString(), hops + 1); }
      if (r.statusCode !== 200) { r.resume(); return rej(new Error('Download failed: HTTP ' + r.statusCode)); }
      const total = Number(r.headers['content-length']) || 0, part = file + '.part', out = fs.createWriteStream(part);
      let got = 0;
      r.on('data', d => { got += d.length; onProgress(got, total); });
      r.pipe(out);
      out.on('finish', () => { if (total && got !== total) return rej(new Error('Download was cut short.')); fs.renameSync(part, file); res(file); });
      out.on('error', rej); r.on('error', rej);
    }).on('error', rej);
    go(url, 0);
  });
}

// The level meter: eight bars that rise with your voice.
const BARS = '▁▂▃▄▅▆▇█';
function meter(level, t, n = 10) {
  let s = '';
  for (let i = 0; i < n; i++) { const wob = 0.55 + 0.45 * Math.sin(t / 90 + i * 1.7); s += BARS[Math.max(0, Math.min(7, Math.round(level * wob * 7 + (level > 0.02 ? 1 : 0))))]; }
  return s;
}

module.exports = { status, record, transcribe, server, audioCtx, VAD_URL, VAD_NAME, download, wav, clean, meter, recorders, which, MODEL_URL, MODEL_MB, MODEL_NAME, RATE };
