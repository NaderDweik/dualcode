'use strict';
// DualCode 1.2.0: aura, group chat, boss fight, pixels, office, replay, map, sound, race.
const test = require('node:test');
const assert = require('node:assert');
const progress = require('../src/cli/progress');
const eggs = require('../src/cli/eggs');

const cap = { color: 'truecolor', motion: 2 };
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
const mem = () => { const m = {}; return { get: (k, d) => (k in m ? m[k] : d), update: (k, v) => { m[k] = v; } }; };

test('aura ranks climb from NPC to Infinite Aura', () => {
  assert.strictEqual(progress.auraOf(0).name, 'NPC');
  assert.strictEqual(progress.auraOf(1000).name, 'Main Character');
  assert.strictEqual(progress.auraOf(40000).name, 'Infinite Aura');
  assert.strictEqual(progress.auraOf(0).next, 1000);
  const a = progress.auraColor(50000, 0), b = progress.auraColor(50000, 3);
  assert.notDeepStrictEqual(a, b); // the top rank drifts through the rainbow
});

test('a finished task earns aura, a failed one costs some, never below zero', () => {
  const st = mem();
  const a = progress.record(st, { kind: 'task', ok: false, date: new Date('2026-12-20T10:00') });
  assert.ok(a.aura >= 0);
  const b = progress.record(st, { kind: 'task', ok: true, date: new Date('2026-12-20T11:00') });
  assert.ok(b.auraGained >= 100);
  assert.strictEqual(progress.load(st).aura, b.aura);
  const c = progress.record(st, { kind: 'task', ok: true, jackpot: true, date: new Date('2026-12-20T12:00') });
  assert.ok(c.auraGained >= 877);
});

test('aura pop counts up and names the rank', () => {
  const f = eggs.auraFrames(cap, 80, { gained: 250, total: 1250, name: 'Main Character', rankUp: true });
  assert.ok(f.length > 20);
  const last = strip(f[f.length - 1].join('\n'));
  assert.match(last, /\+250 aura/);
  assert.match(last, /AURA RANK UP → Main Character/);
  assert.strictEqual(eggs.auraFrames({ color: null, motion: 0 }, 80, { gained: 100, total: 100, name: 'NPC' }).length, 1);
});

const gc = require('../src/cli/groupchat');
const PROFILES = [{ id: 'c', label: 'Claude', cli: 'claude' }, { id: 'x', label: 'Codex', cli: 'codex' }];
const LOG = [
  { kind: 'user', text: 'old ask' },
  { kind: 'user', text: 'add a login page' },
  { kind: 'route', profile: 'c', role: 'planner' },
  { kind: 'step', profile: 'c', phase: 'plan', text: 'Plan ready: 2 packages.' },
  { kind: 'route', profile: 'x', role: 'builder' },
  { kind: 'step', profile: 'x', phase: 'work', text: 'Built: login form' },
  { kind: 'step', profile: 'c', phase: 'review', text: 'Verified: form works' },
  { kind: 'warn', profile: 'x', phase: 'work', text: 'Tests were flaky' },
  { kind: 'result', text: 'Login page is live' },
];

test('group chat turns the last run into a thread with reactions', () => {
  const t = gc.thread(LOG, PROFILES);
  assert.strictEqual(t[0].who, 'You');
  assert.strictEqual(t[0].text, 'add a login page');
  assert.ok(!t.some(m => m.text === 'old ask'));
  const built = t.find(m => /Built: login form/.test(m.text));
  assert.ok(built && built.react && built.react.ok, 'the review reacts to the build');
  assert.ok(t.some(m => m.react && m.react.ok === false));
  assert.ok(t[t.length - 1].done);
  assert.strictEqual(t.filter(m => m.who === 'You').length, 1);
});

test('group chat frames fit the width and fall back to one still frame', () => {
  const msgs = gc.thread(LOG, PROFILES);
  for (const cols of [40, 80, 140]) {
    const f = gc.chatFrames(cap, cols, msgs, 30);
    assert.ok(f.length > 10);
    for (const fr of f) for (const l of fr) assert.ok(strip(l).length <= cols, `line wider than ${cols}`);
    assert.match(strip(f[f.length - 1].join('\n')), /Login page is live/);
  }
  assert.strictEqual(gc.chatFrames({ color: null, motion: 0 }, 80, msgs, 30).length, 1);
});

const boss = require('../src/cli/boss');
const FIX = [{kind:'user',text:'fix the failing tests'},{kind:'route',profile:'c',role:'planner',phase:'plan',index:0},{kind:'step',profile:'c',phase:'plan',text:'Plan ready: 2 packages.'},{kind:'route',profile:'x',role:'builder',phase:'work',index:1},{kind:'step',profile:'x',phase:'work',index:1,text:'Built: a'},{kind:'step',profile:'c',phase:'review',index:1,text:'Review found problems: x'},{kind:'step',profile:'c',phase:'review',index:1,text:'Verified: a'},{kind:'step',profile:'x',phase:'work',index:2,text:'Built: b'},{kind:'step',profile:'c',phase:'review',index:2,text:'Verified: b'},{kind:'result',text:'done',files:['a','b','c']}];

test('boss fight reads a fix run: HP from packages, strikes from rejected reviews', () => {
  const f = boss.fight(FIX, PROFILES);
  assert.strictEqual(f.hp, 2);
  assert.deepStrictEqual(f.events.map(e => e.type), ['strike', 'hit', 'hit', 'ko']);
  assert.strictEqual(f.tier, 'EPIC');
  assert.strictEqual(f.boss, 'THE RED SUITE');
  assert.ok(f.won && f.loot[0] === 'EPIC drop');
  assert.strictEqual(boss.fight(LOG.slice(0, 2).concat(LOG.slice(2, 6)), PROFILES), null); // not a fix, no fight
  assert.ok(boss.fight(LOG, PROFILES, { force: true }));
});

test('boss frames fit every width, end on K.O. with loot, and fall back to one still frame', () => {
  const f = boss.fight(FIX, PROFILES);
  for (const cols of [40, 80, 140]) {
    const fr = boss.bossFrames(cap, cols, f);
    assert.ok(fr.length > 50);
    for (const frame of fr) for (const line of frame) assert.ok(strip(line).length <= cols - 1, cols + ': ' + strip(line));
    const last = fr[fr.length - 1].map(strip).join('\n');
    assert.match(last, /K\.O\./);
    assert.match(last, /drop/);
  }
  assert.strictEqual(boss.bossFrames({ color: '', motion: 0 }, 80, f).length, 1);
});

const fx = require('../src/cli/fx');
const petMod = require('../src/cli/pet');
const vibesMod = require('../src/cli/vibes');
test('pixel engine: two pixel rows become one row of half blocks with a background', () => {
  const R = [255, 0, 0], B = [0, 0, 255];
  const [row] = fx.pixels([[R, R, null, null], [R, B, B, null]]);
  assert.deepStrictEqual(row.slice(0, 3).map(c => c.ch), ['█', '▀', '▄']);
  assert.deepStrictEqual(row[1].bg, B);
  assert.strictEqual(row[3], null);
  assert.match(fx.row({ color: true, truecolor: true }, row), /48;2;0;0;255/);
});
test('pixel pet: every kind is a 6×9 map, defaults to ascii, and draws half blocks in colour', () => {
  for (const [k, m] of Object.entries(petMod.PIXELS)) {
    assert.strictEqual(m.rows.length, 6, k);
    for (const r of [...m.rows, m.alt]) assert.strictEqual(r.length, 9, k);
    const g = petMod.pixelSprite(k, 'idle', { facing: 1, step: 1, body: [200, 160, 120], t: 1 });
    assert.strictEqual(g.length, 6); assert.ok(g.every(r => r.length === 9));
  }
  assert.strictEqual(petMod.settings(mem(), 'Mochi').style, 'ascii');
  const tc = { color: true, truecolor: true, motion: 2 };
  const lines = vibesMod.render(null, 12345, 70, tc, { pet: { name: 'Mochi', kind: 'fox', style: 'pixel', on: true } });
  assert.ok(lines.some(l => /[▀▄]/.test(l)), 'half blocks drawn');
  assert.ok(lines.some(l => /48;2;/.test(l)), 'background colour used');
  const plain = vibesMod.render(null, 12345, 70, {}, { pet: { name: 'Mochi', kind: 'fox', style: 'pixel', on: true } });
  assert.ok(!plain.some(l => /[▀▄]/.test(l)), 'no colour falls back to text');
});

test('office: handoffs run you → agents → you, repeats dropped', () => {
  const office = require('../src/cli/office');
  const log = [{ kind: 'user', text: 'old' }, { kind: 'route', profile: 'z' }, { kind: 'user', text: 'fix it' },
    { kind: 'route', profile: 'c', phase: 'plan' }, { kind: 'step', profile: 'c', phase: 'work' },
    { kind: 'step', profile: 'x', phase: 'review' }, { kind: 'result', text: 'ok', files: ['a', 'b'] }];
  const o = office.handoffs(log, [{ id: 'c', label: 'Claude', cli: 'claude' }, { id: 'x', label: 'Codex', cli: 'codex' }]);
  assert.deepStrictEqual(o.stations.map(s => s.id), ['you', 'c', 'x']);
  assert.deepStrictEqual(o.moves.map(m => m.from + '>' + m.to), ['you>c', 'c>x', 'x>you']);
  assert.strictEqual(o.moves[2].phase, 'done');
  assert.strictEqual(o.moves[2].files, 2);
  const blocked = office.handoffs([{ kind: 'user' }, { kind: 'route', profile: 'c' }, { kind: 'blocked' }]);
  assert.strictEqual(blocked.moves.at(-1).phase, 'blocked');
});

test('office: animates within the width, one still frame without motion', () => {
  const office = require('../src/cli/office');
  const o = office.handoffs([{ kind: 'user' }, { kind: 'route', profile: 'a' }, { kind: 'step', profile: 'b' }, { kind: 'result', files: [] }],
    [{ id: 'a', label: 'Claude', cli: 'claude' }, { id: 'b', label: 'Gemini', cli: 'gemini' }]);
  for (const cols of [40, 80, 140]) {
    const f = office.officeFrames(cap, cols, o);
    assert.ok(f.length > 60);
    for (const fr of [f[0], f[Math.floor(f.length / 2)], f.at(-1)]) for (const l of fr) assert.ok(strip(l).length <= cols, cols + ': ' + strip(l).length);
    assert.match(strip(f.at(-1).join('\n')), /shipped/);
  }
  const still = office.officeFrames({ color: false, motion: 0 }, 80, o);
  assert.strictEqual(still.length, 1);
  assert.match(still[0].join('\n'), /Claude/);
});

test('replay: slices the last run, paces it and writes a valid asciinema cast', () => {
  const replay = require('../src/cli/replay');
  const log = [
    { kind: 'user', text: 'old', t: 1000 }, { kind: 'result', text: 'x', t: 2000 },
    { kind: 'user', text: 'add a login page', t: 10000 },
    { kind: 'route', profile: 'claude', role: 'lead', t: 10050 },
    { kind: 'step', text: 'building', t: 70000 },
    { kind: 'result', text: 'done', files: [], t: 70100 },
  ];
  const run = replay.slice(log);
  assert.equal(run.length, 4);
  assert.equal(run[0].text, 'add a login page');
  const tl = replay.timeline(run, { speed: 10, min: 60, max: 1400 });
  assert.deepEqual(tl.map(s => s.at), [0, 60, 1460, 1520]);
  const lines = replay.cast({ at: 10000, goal: 'add a login page', entries: run }, { cols: 80, rows: 24 }).trim().split('\n');
  const head = JSON.parse(lines[0]);
  assert.equal(head.version, 2);
  assert.equal(head.width, 80);
  assert.match(head.title, /login page/);
  const ev = lines.slice(1).map(l => JSON.parse(l));
  assert.ok(ev.length >= 2);
  for (const [t, kind, text] of ev) { assert.equal(typeof t, 'number'); assert.equal(kind, 'o'); assert.match(text, /\r\n$/); }
  assert.ok(ev.every((e, i) => !i || e[0] >= ev[i - 1][0]));
});

test('replay: saves recordings under the home folder and keeps the newest 30', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const replay = require('../src/cli/replay');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-replay-'));
  try {
    for (let i = 0; i < 33; i++) replay.save(home, [{ kind: 'user', text: 'task ' + i, t: Date.UTC(2026, 0, 1, 0, 0, i) }, { kind: 'result', text: 'ok', t: Date.UTC(2026, 0, 1, 0, 0, i) + 500 }]);
    const ids = replay.list(home);
    assert.equal(ids.length, 30);
    assert.equal(replay.load(home, ids[0]).goal, 'task 32');
    assert.equal(replay.save(home, [{ kind: 'user', text: 'hi', t: 1 }]), null);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('map: systems group by folder, count touched files, and render a galaxy', () => {
  const m = require('../src/cli/map');
  const list = ['src/a.js', 'src/b.js', 'src/c/d.js', 'test/x.js', 'README.md'];
  const hot = m.touched([{ kind: 'result', files: [{ path: 'src/a.js' }, 'README.md'] }], '.');
  assert.deepEqual([...hot].sort(), ['README.md', 'src/a.js']);
  const sys = m.systems(list, hot);
  assert.equal(sys[0].name, 'src'); assert.equal(sys[0].files.length, 3); assert.equal(sys[0].hot, 1);
  assert.equal(sys.find(s => s.name === '·').hot, 1);
  assert.deepEqual(m.systems(list, hot, 'src').map(s => s.name).sort(), ['c', '·']);
  const still = m.galaxy({ color: 'truecolor', motion: 0 }, 80, { list, hot });
  assert.equal(still.length, 1);
  const txt = strip([].concat(still[0]).join('\n'));
  assert.match(txt, /Galaxy · 5 files · 3 systems · 2 touched last run/);
  assert.match(txt, /✦/); assert.match(txt, /src\/ 3/);
});

test('sound: valid WAV, player choice, off by default', () => {
  const s = require('../src/cli/sound');
  const b = s.wav(s.CUES.done);
  assert.equal(b.toString('ascii', 0, 4), 'RIFF'); assert.equal(b.toString('ascii', 8, 12), 'WAVE');
  assert.equal(b.readUInt32LE(40), b.length - 44); assert.ok(b.length > 10000);
  assert.equal(s.player('darwin')[0], 'afplay');
  assert.equal(s.player('linux', c => c === 'aplay')[0], 'aplay');
  assert.equal(s.player('linux', () => false), null);
  assert.equal(s.enabled(mem()), false);
  assert.equal(s.play('done', { store: mem(), dir: '/nonexistent' }), false);
});

test('race: records duel winners and draws a leaderboard and cards', () => {
  const race = require('../src/cli/race');
  const store = mem();
  const pkgs = [{ goal: 'add toggle', duelResult: { winner: 'B', why: 'tests pass', a: { label: 'Claude' }, b: { label: 'Codex' },
    sides: [{ files: 2, add: 10, del: 1, check: 'failed' }, { files: 3, add: 20, del: 4, check: 'passed' }] } }, { goal: 'x' }];
  const list = race.results({ workflow: { packages: pkgs } });
  assert.equal(list.length, 1);
  const board = race.record(store, list);
  assert.equal(board.races, 1);
  assert.deepEqual(board.models.Codex, { w: 1, l: 0, t: 0 });
  assert.equal(race.standings(board)[0].model, 'Codex');
  const c = new Proxy({}, { get: () => s => s });
  assert.match(race.leaderboard(c, board).join('\n'), /Codex.*1 won/);
  assert.match(race.card(c, list[0], 80).join('\n'), /★ Codex wins — tests pass/);
  assert.match(race.leaderboard(c, {}).join('\n'), /No races yet/);
});
