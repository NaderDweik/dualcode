'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const v = require('../src/cli/voice');
const editor = require('../src/cli/editor');

test('voice: whisper output is cleaned of markers, a WAV header is right, short audio is refused', async () => {
  assert.equal(v.clean(' [BLANK_AUDIO]\n Fix the login test.\n (music) and add a check\n'), 'Fix the login test. and add a check');
  const w = v.wav(Buffer.alloc(3200));
  assert.equal(w.toString('ascii', 0, 4), 'RIFF'); assert.equal(w.readUInt32LE(24), 16000); assert.equal(w.readUInt32LE(40), 3200);
  assert.match((await v.transcribe(Buffer.alloc(100), { whisper: 'x', model: 'y' })).error, /Too short/);
  let seen;
  const got = await v.transcribe(Buffer.alloc(32000), { whisper: '/bin/whisper', model: '/m.bin', lang: 'ar', execFile: (bin, args, o, cb) => { seen = args; cb(null, ' مرحبا  \n'); return { kill() {} }; } });
  assert.equal(got.text, 'مرحبا');
  assert.deepEqual(seen.slice(0, 2), ['-m', '/m.bin']); assert.ok(seen.includes('ar'));
});

test('voice: the recorder streams PCM, shows a level and stops cleanly', async () => {
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.kill = () => setImmediate(() => child.emit('close', 0));
  const rec = v.record(['/bin/arecord', []], { spawn: () => child });
  const loud = Buffer.alloc(3200); for (let i = 0; i < 1600; i++) loud.writeInt16LE(i % 2 ? 12000 : -12000, i * 2);
  child.stdout.emit('data', loud);
  assert.ok(rec.level() > 0.2);
  const pcm = await rec.stop();
  assert.equal(pcm.length, 3200);
  assert.match(v.record(null).error, /No sound recorder/);
});

// The input box with a fake voice: keys go in as data events.
function box(voice) {
  const stdin = new EventEmitter(); Object.assign(stdin, { isTTY: false, setRawMode() {}, pause() {}, resume() {}, setEncoding() {} });
  const stdout = { columns: 80, write() {} };
  const c = new Proxy({}, { get: () => s => s });
  const p = editor.prompt({ stdin, stdout, c, history: [], voice });
  return { p, key: s => stdin.emit('data', s) };
}
const wait = ms => new Promise(r => setTimeout(r, ms));

test('voice: holding Space records, letting go puts the words in the box; Esc cancels; off types a space', async () => {
  let began = 0, cancelled = 0;
  const voice = { on: () => true, begin: () => { began++; return { ms: () => 0, level: () => 0, stop: async () => Buffer.alloc(32000), cancel: () => { cancelled++; } }; },
    transcribe: async () => ({ text: 'fix the login test' }) };
  const a = box(voice);
  a.key(' '); await wait(30);
  for (let i = 0; i < 6; i++) { a.key(' '); await wait(30); } // the key repeats while held
  await wait(400); // released
  a.key('\r');
  assert.deepEqual(await a.p, { submit: 'fix the login test' });
  assert.equal(began, 1);

  const b = box(voice);
  b.key(' '); await wait(30); b.key('\x1b'); await wait(80);
  b.key('hi\r');
  assert.deepEqual(await b.p, { submit: 'hi' });
  assert.equal(cancelled, 1);

  const t = box(voice); // a tap records until the next Space
  t.key(' '); await wait(900); t.key(' '); await wait(60); t.key('\r');
  assert.deepEqual(await t.p, { submit: 'fix the login test' });

  const off = box({ ...voice, on: () => false });
  off.key(' x\r');
  assert.deepEqual(await off.p, { submit: ' x' });
});

test('voice: keys typed while the speech is turned into text apply after it lands', async () => {
  let release;
  const voice = { on: () => true, begin: () => ({ ms: () => 0, level: () => 0, stop: async () => Buffer.alloc(32000), cancel() {} }),
    transcribe: () => new Promise(r => { release = () => r({ text: 'add a test' }); }) };
  const a = box(voice);
  a.key(' '); await wait(30); for (let i = 0; i < 5; i++) { a.key(' '); await wait(30); }
  await wait(400);
  a.key(' please\r'); // typed while still transcribing
  release();
  assert.deepEqual(await a.p, { submit: 'add a test please' });
});

test('voice: steady silence is not sent to speech to text', async () => {
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.kill = () => setImmediate(() => child.emit('close', 0));
  const rec = v.record(['/bin/arecord', []], { spawn: () => child });
  const hum = Buffer.alloc(3200); for (let i = 0; i < 1600; i++) hum.writeInt16LE(i % 2 ? 20 : -20, i * 2);
  child.stdout.emit('data', hum); child.stdout.emit('data', hum);
  assert.equal(rec.heard(), false);
  const talk = Buffer.alloc(3200); for (let i = 0; i < 1600; i++) talk.writeInt16LE(i % 2 ? 9000 : -9000, i * 2);
  child.stdout.emit('data', talk);
  assert.equal(rec.heard(), true);
  await rec.stop();
});

test('voice: the words show while you talk, and letting go keeps the full sentence', async () => {
  let t = 0, calls = 0;
  const frames = [];
  const voice = { on: () => true,
    begin: () => ({ ms: () => t, level: () => 0.5, heard: () => true, pcm: () => Buffer.alloc(t * 32), stop: async () => Buffer.alloc(t * 32), cancel() {} }),
    transcribe: async pcm => { calls++; return { text: pcm.length > 40000 ? 'add a dark mode toggle' : 'add a dark' }; } };
  const stdin = new EventEmitter(); Object.assign(stdin, { isTTY: false, setRawMode() {}, pause() {}, resume() {}, setEncoding() {} });
  const stdout = { columns: 80, write: s => frames.push(s) };
  const p = editor.prompt({ stdin, stdout, c: new Proxy({}, { get: () => s => s }), history: [], voice });
  stdin.emit('data', ' ');
  for (let i = 0; i < 60; i++) { t += 50; stdin.emit('data', ' '); await wait(25); }
  assert.ok(frames.some(f => f.includes('add a dark')), 'live words were drawn');
  const before = calls;
  await wait(400);
  stdin.emit('data', '\r');
  assert.deepEqual(await p, { submit: 'add a dark mode toggle' });
  assert.ok(calls <= before + 1, 'at most one last pass after letting go');
});

test('input: two commands typed ahead stay two commands, also when the terminal turned Enter into a newline', async () => {
  const a = box(null);
  a.key('/badge\r/bug\r');
  assert.deepEqual(await a.p, { submit: '/badge' });
  const b = box(null);
  assert.deepEqual(await b.p, { submit: '/bug' });
  const d = box(null);
  d.key('/stats\n/map\n'); // read the moment the box opens: typed while a command ran
  assert.deepEqual(await d.p, { submit: '/stats' });
  assert.deepEqual(await box(null).p, { submit: '/map' });
});
