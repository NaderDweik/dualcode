'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fx = require('../src/cli/fx');
const vibes = require('../src/cli/vibes');
const progress = require('../src/cli/progress');
const eggs = require('../src/cli/eggs');
const wrapped = require('../src/cli/wrapped');
const weather = require('../src/cli/weather');

const cap = { color: 'truecolor', motion: 2 };
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
const at = s => new Date(s + 'T12:00:00');
const memStore = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? m.get(k) : d), update: (k, v) => m.set(k, v) }; };

test('vibes: the holidays land on the right days', () => {
  const id = s => vibes.holiday(at(s))?.id;
  assert.strictEqual(id('2026-12-24'), 'christmas');
  assert.strictEqual(id('2026-12-31'), 'newyear');
  assert.strictEqual(id('2027-02-09'), 'lunar');
  assert.strictEqual(id('2026-04-05'), 'easter');
  assert.strictEqual(id('2026-04-12'), 'easter'); // Orthodox
  assert.strictEqual(id('2026-03-20'), 'eid');
  assert.strictEqual(id('2026-11-26'), 'thanksgiving');
  assert.strictEqual(id('2026-10-31'), 'halloween');
  assert.strictEqual(id('2026-11-02'), 'muertos');
  assert.strictEqual(id('2026-06-03'), undefined);
  assert.strictEqual(vibes.holiday(at('2026-06-03'), { birthday: '06-03' }).id, 'birthday');
  assert.deepStrictEqual(vibes.holiday(at('2027-12-21')), { id: 'dcbday', detail: 1 });
  assert.strictEqual(vibes.pick('off'), null);
  assert.strictEqual(vibes.pick('night').id, 'night');
});

test('vibes: every scene draws 3 lines that fit the width, with a pet and weather', () => {
  for (const { id } of vibes.LIST.concat([{ id: 'god' }, { id: 'birthday' }, { id: 'dcbday' }])) {
    for (const mood of [null, 'jump', 'hide', 'love', 'treat']) {
      const lines = vibes.render({ id, detail: 1 }, 12345, 70, cap, { pet: mood && { mood, at: 11000, name: 'Mochi' }, weather: 'storm' });
      assert.strictEqual(lines.length, vibes.HEIGHT + (mood ? 1 : 0), id);
      for (const l of lines) assert.ok([...strip(l)].length <= 70, id + ' too wide');
    }
  }
  assert.deepStrictEqual(vibes.render({ id: 'night' }, 0, 70, { color: null }), []);
  assert.strictEqual(vibes.catName('a'), vibes.catName('a'));
});

test('progress: XP, levels, streaks and badges', () => {
  const st = memStore();
  const a = progress.record(st, { kind: 'task', ok: true, files: 3, ms: 30000, tokens: 9000, date: new Date('2026-12-20T02:00') });
  assert.ok(a.gained > 0 && a.levelUp);
  assert.ok(a.badges.some(b => b[0] === 'first') && a.badges.some(b => b[0] === 'owl'));
  const b = progress.record(st, { kind: 'chat', date: new Date('2026-12-21T10:00') });
  assert.strictEqual(b.streak, 2); assert.ok(b.streakUp);
  const c = progress.record(st, { kind: 'quick', date: new Date('2026-12-23T10:00') });
  assert.strictEqual(c.streak, 1); // a day was missed
  assert.ok(!progress.record(st, { kind: 'quick', date: new Date('2026-12-23T11:00') }).badges.some(x => x[0] === 'first')); // only once
  assert.match(progress.tag(progress.load(st)), /^Lv \d+$/);
  assert.strictEqual(progress.levelOf(0), 1);
  assert.strictEqual(progress.rankOf(0), 'Prompt Kid');
  assert.strictEqual(progress.rankOf(99999), 'Legend of the Terminal');
});

test('eggs: special messages, the Konami code and the jackpot', () => {
  assert.strictEqual(eggs.react('thank you!').kind, 'thanks');
  assert.strictEqual(eggs.react('42').run, false);
  assert.deepStrictEqual([eggs.react('sudo fix it').kind, eggs.react('sudo fix it').text], ['sudo', 'fix it']);
  assert.strictEqual(eggs.react('wtf is this').kind, 'calm');
  assert.strictEqual(eggs.react('deploy it', new Date('2026-12-25T17:00')).kind, 'friday');
  assert.strictEqual(eggs.react('add a login page'), null);
  const k = eggs.konami();
  assert.ok(!k.feed('\x1b[A\x1b[A\x1b[B\x1b[B\x1b'));
  assert.ok(k.feed('[D\x1b[C\x1b[D\x1b[Cba')); // split inside an arrow
  assert.ok(eggs.jackpot({ ms: 427200 }) && eggs.jackpot({ tokens: { read: 12777 } }) && !eggs.jackpot({ ms: 1000 }));
  for (const f of [eggs.calmFrames(cap, 60), eggs.heartsFrames(cap, 60), eggs.slotFrames(cap, 60), eggs.levelUpFrames(cap, 60, { level: 4 }), eggs.badgeFrames(cap, 60, ['x', 'X', 'y']), eggs.godFrames(cap, 60)]) {
    assert.ok(f.length > 1 && f.every(fr => fr.length === f[0].length));
  }
  assert.strictEqual(eggs.calmFrames({ color: null }, 60).length, 1); // no motion: one still frame
});

test('wrapped: slides and a share card', () => {
  const st = memStore();
  progress.record(st, { kind: 'task', ok: true, files: 2, accounts: ['Claude'] });
  const s = progress.load(st), list = wrapped.slides(s, { name: 'A<b>' });
  assert.ok(list.length >= 7);
  assert.strictEqual(wrapped.frame(null, list[1], 9, 60, 14, 1, list.length).length, 14);
  const svg = wrapped.card(s, { name: 'A<b>' });
  assert.match(svg, /^<svg/); assert.ok(!svg.includes('A<b>') && svg.includes('A&lt;B&gt;'));
});

test('weather: descriptions map to the overlay', () => {
  assert.deepStrictEqual(['Light rain shower', 'Heavy snow', 'Thundery outbreaks', 'Mist', 'Sunny'].map(weather.kindOf), ['rain', 'snow', 'storm', 'fog', null]);
  const st = memStore(); st.update('cli.weather', { at: Date.now(), kind: 'snow' });
  assert.strictEqual(weather.now(st, { fetch: () => { throw new Error('no network'); } }), 'snow');
});

test('fx: gradient keeps the text, gauge clamps', () => {
  assert.strictEqual(strip(fx.gradient(cap, 'hello', [[0, 0, 0], [255, 255, 255]])), 'hello');
  assert.ok(strip(fx.gauge(cap, 150, 5)).length >= 5);
});

test('pet: every kind, colour and mood draws inside its zone, and talks', () => {
  const pet = require('../src/cli/pet');
  for (const kind of Object.keys(pet.KINDS)) {
    for (const f of Object.keys(pet.FACES)) assert.ok(pet.sprite(kind, f).every(r => [...r].length <= pet.SW + 1), kind + ' ' + f);
    for (const mood of [null, 'cheer', 'level', 'sad', 'love', 'treat', 'hello']) {
      const lines = vibes.render({ id: 'night' }, 20000, 90, cap, { pet: { kind, color: 'rainbow', name: 'Mochi', mood, at: 19000, say: 'shipped! 4 files ✦' } });
      assert.strictEqual(lines.length, vibes.HEIGHT + 1);
      for (const l of lines) assert.ok([...strip(l)].length <= 90);
    }
  }
  const talking = vibes.render(null, 3000, 90, cap, { pet: { kind: 'cat', name: 'Mochi', mood: 'cheer', at: 1000, say: 'hello there' } }).map(strip).join('\n');
  assert.match(talking, /hello there/);
  assert.ok(pet.talking({ say: 'hi', at: 1000 }, 2000) && !pet.talking({ say: 'hi', at: 1000 }, 60000));
  assert.deepStrictEqual(pet.settings(null, 'Bit'), { kind: 'cat', color: 'ginger', name: 'Bit', on: true, style: 'ascii' });
  assert.deepStrictEqual(vibes.render({ id: 'night' }, 0, 90, cap, { pet: { on: false } }).length, vibes.HEIGHT);
});
