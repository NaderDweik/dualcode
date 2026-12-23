'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { VT } = require('../src/cli/vt');
const screen = require('../src/cli/screen');

const rows = v => Array.from({ length: v.size }, (_, k) => v.row(v.dropped + k).ch.join(''));

test('vt: soft wraps join when copied, newlines do not', () => {
  const v = new VT(10, 4);
  v.write('hello world, wrap me\nline2');
  assert.deepStrictEqual(rows(v).slice(0, 3), ['hello worl', 'd, wrap me', 'line2']);
  assert.strictEqual(v.text(v.dropped, 0, v.dropped + 2, 9), 'hello world, wrap me\nline2');
});

test('vt: lines scrolled off the top go into the scrollback', () => {
  const v = new VT(20, 3);
  v.write('1\n2\n3\n4\n5');
  assert.strictEqual(v.history.length, 2);
  assert.deepStrictEqual(rows(v), ['1', '2', '3', '4', '5']);
});

test('vt: cursor moves, erases and colours', () => {
  const v = new VT(20, 4);
  v.write('abcdef\x1b[3D\x1b[K\x1b[1;31mX\x1b[0m\x1b[2;5Hy');
  assert.strictEqual(rows(v)[0], 'abcX');
  assert.strictEqual(v.styles[v.screen[0].st[3]], '1;31');
  assert.strictEqual(v.screen[1].ch.join(''), '    y');
  v.write('\x1b[38;2;10;20;30;48;5;200mz');
  assert.strictEqual(v.styles[v.screen[1].st[5]], '38;2;10;20;30;48;5;200');
});

test('vt: wide characters take two cells and wrap whole', () => {
  const v = new VT(5, 3);
  v.write('ab中文x');
  assert.deepStrictEqual(rows(v).slice(0, 2), ['ab中 ', '文x']);
  assert.strictEqual(v.text(v.dropped, 0, v.dropped + 1, 4), 'ab中 文x');
});

test('vt: redrawing in place (the live panel) does not add scrollback', () => {
  const v = new VT(30, 6);
  v.write('log line\n');
  for (let k = 0; k < 50; k++) v.write('\x1b[J' + 'status ' + k + '\n  box\x1b[1A\r');
  assert.strictEqual(v.history.length, 0);
  assert.match(rows(v)[1], /status 49/);
});

test('vt: alternate screen keeps the conversation underneath', () => {
  const v = new VT(20, 4);
  v.write('keep me');
  v.write('\x1b[?1049h\x1b[Hfull screen app\x1b[?1049l');
  assert.strictEqual(rows(v)[0], 'keep me');
});

test('vt: answers cursor-position queries itself and keeps links', () => {
  let reply = '';
  const v = new VT(20, 5, { reply: s => { reply = s; } });
  v.write('ab\x1b[3;5H\x1b[6n');
  assert.strictEqual(reply, '\x1b[3;5R');
  v.write('\x1b]8;;file:///tmp/a.js\x07a.js\x1b]8;;\x07 x');
  assert.strictEqual(v.links[v.screen[2].ln[4]], 'file:///tmp/a.js');
  assert.strictEqual(v.screen[2].ln[9], 0);
});

test('vt: a resize re-wraps long lines and keeps the cursor on its character', () => {
  const v = new VT(10, 4);
  v.write('0123456789abcdefghij\nnext');
  v.resize(25, 4);
  assert.deepStrictEqual(rows(v).filter(Boolean), ['0123456789abcdefghij', 'next']);
  assert.deepStrictEqual([v.x, v.y], [4, 1]);
  v.resize(6, 4);
  assert.deepStrictEqual(rows(v).filter(Boolean), ['012345', '6789ab', 'cdefgh', 'ij', 'next']);
  assert.strictEqual(v.row(v.screenTop + v.y).ch.join(''), 'next');
});

// ——— screen.js with fake terminal streams ———
function fake(cols = 40, rowsN = 6) {
  const out = []; const stdout = new EventEmitter(); Object.assign(stdout, { isTTY: true, columns: cols, rows: rowsN, write: s => { out.push(String(s)); return true; } });
  const stderr = new EventEmitter(); Object.assign(stderr, { isTTY: true, write: s => { out.push(String(s)); return true; } });
  const stdin = new EventEmitter(); Object.assign(stdin, { isTTY: true, setRawMode() {} });
  const got = []; stdin.on('data', d => got.push(String(d)));
  const copied = [], opened = [];
  const scr = screen.start({ stdin, stdout, stderr, env: {}, copy: t => { copied.push(t); return true; }, paste: () => 'PASTED', open: t => { opened.push(t); return true; } });
  return { scr, stdin, stdout, stderr, out, got, copied, opened };
}
const mouse = (b, x, y, down = true) => '\x1b[<' + b + ';' + x + ';' + y + (down ? 'M' : 'm');

test('screen: drag selects and copies on release; the app never sees the drag', () => {
  const t = fake();
  try {
    t.stdout.write('hello world\nsecond line\n');
    t.scr.frame();
    t.stdin.emit('data', mouse(0, 1, 1) + mouse(32, 3, 1) + mouse(32, 5, 1) + mouse(0, 5, 1, false));
    assert.deepStrictEqual(t.copied, ['hello']);
    assert.deepStrictEqual(t.got, []);
    t.stdin.emit('data', mouse(0, 7, 1) + mouse(32, 6, 2) + mouse(0, 6, 2, false));
    assert.strictEqual(t.copied[1], 'world\nsecond');
  } finally { t.scr.stop({ print: false }); }
});

test('screen: double-click copies a word or path, triple-click the line', () => {
  const t = fake();
  try {
    t.stdout.write('see src/cli/main.js:42 now\n');
    t.stdin.emit('data', mouse(0, 8, 1) + mouse(0, 8, 1, false) + mouse(0, 8, 1) + mouse(0, 8, 1, false));
    assert.strictEqual(t.copied.at(-1), 'src/cli/main.js:42');
    t.stdin.emit('data', mouse(0, 8, 1) + mouse(0, 8, 1, false));
    assert.strictEqual(t.copied.at(-1), 'see src/cli/main.js:42 now');
  } finally { t.scr.stop({ print: false }); }
});

test('screen: the wheel scrolls back, any key or Esc jumps to the bottom', () => {
  const t = fake(40, 4);
  try {
    for (let k = 0; k < 20; k++) t.stdout.write('line ' + k + '\n');
    t.scr.frame();
    t.stdin.emit('data', mouse(64, 1, 1));
    t.scr.frame();
    assert.match(t.out.join(''), /lines below/);
    t.stdin.emit('data', '\x1b');
    assert.deepStrictEqual(t.got, [], 'Esc only jumps back');
    t.stdin.emit('data', mouse(64, 1, 1));
    t.stdin.emit('data', 'a');
    assert.deepStrictEqual(t.got, ['a']);
  } finally { t.scr.stop({ print: false }); }
});

test('screen: clicks reach the app when it asks for the mouse; links open on click', () => {
  const t = fake();
  try {
    t.stdout.write('\x1b[?1000h\x1b[?1006hpick me\n');
    t.stdin.emit('data', mouse(0, 2, 1) + mouse(0, 2, 1, false));
    assert.deepStrictEqual(t.got, [mouse(0, 2, 1) + mouse(0, 2, 1, false)]);
    t.stdout.write('\x1b[?1000l\x1b[?1006lopen https://example.com/x now\n');
    t.stdin.emit('data', mouse(0, 12, 2) + mouse(0, 12, 2, false));
    assert.deepStrictEqual(t.opened, ['https://example.com/x']);
  } finally { t.scr.stop({ print: false }); }
});

test('screen: middle-click pastes the selection, right-click pastes the clipboard', () => {
  const t = fake();
  try {
    t.stdout.write('copy this\n');
    t.stdin.emit('data', mouse(0, 1, 1) + mouse(32, 4, 1) + mouse(0, 4, 1, false));
    t.stdin.emit('data', mouse(0, 20, 3) + mouse(0, 20, 3, false));
    t.stdin.emit('data', mouse(1, 1, 3));
    t.stdin.emit('data', mouse(2, 1, 3));
    return new Promise(r => setImmediate(r)).then(() => {
      assert.deepStrictEqual(t.got, ['\x1b[200~copy\x1b[201~', '\x1b[200~PASTED\x1b[201~']);
    }).finally(() => t.scr.stop({ print: false }));
  } catch (e) { t.scr.stop({ print: false }); throw e; }
});

test('screen: on quit the conversation is printed into the normal terminal', () => {
  const t = fake();
  t.stdout.write('\x1b[32mfirst\x1b[0m\nsecond\n');
  t.out.length = 0;
  t.scr.stop();
  const all = t.out.join('');
  assert.ok(all.indexOf('\x1b[?1049l') < all.indexOf('first'));
  assert.match(all.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''), /first\nsecond/);
  assert.strictEqual(screen.active(), false);
});

test('screen: around() gives a child program the normal screen', () => {
  const t = fake();
  try {
    t.out.length = 0;
    const r = screen.around(() => { t.stdout.write('child output'); return 7; });
    assert.strictEqual(r, 7);
    const all = t.out.join('');
    assert.ok(all.indexOf('\x1b[?1049l') < all.indexOf('child output') && all.lastIndexOf('\x1b[?1049h') > all.indexOf('child output'));
  } finally { t.scr.stop({ print: false }); }
});

test('screen: only real terminals go full screen', () => {
  const tty = { isTTY: true, setRawMode() {} };
  assert.strictEqual(screen.wanted({ stdin: tty, stdout: tty, env: {} }), true);
  assert.strictEqual(screen.wanted({ stdin: tty, stdout: tty, env: {}, flags: { classic: true } }), false);
  assert.strictEqual(screen.wanted({ stdin: tty, stdout: tty, env: {}, setting: 'classic' }), false);
  assert.strictEqual(screen.wanted({ stdin: tty, stdout: { isTTY: false }, env: {} }), false);
});

test('screen: double-clicks in a menu go to the menu, not to word selection', () => {
  const t = fake();
  try {
    t.stdout.write('\x1b[?1000h\x1b[?1006h  Haiku   fastest\n');
    const click = mouse(0, 4, 1) + mouse(0, 4, 1, false);
    t.stdin.emit('data', click); t.stdin.emit('data', click);
    assert.deepStrictEqual(t.got, [click, click]);
    assert.deepStrictEqual(t.copied, []);
  } finally { t.scr.stop({ print: false }); }
});

test('comeback: schedules a systemd user timer and cancels it', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const comeback = require('../src/cli/comeback');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-cb-')), calls = [];
  const run = (bin, args) => { calls.push([bin, ...args]); return { status: 0 }; };
  const bin = path.join(home, 'bin'); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'systemd-run'), '');
  const at = Date.now() + 3600e3;
  const rec = comeback.schedule({ cwd: '/w', at, home, env: { PATH: bin, HOME: home }, platform: 'linux', run, argv: ['node', 'dc.js', 'resume', '-C', '/w'] });
  assert.strictEqual(rec.kind, 'systemd');
  assert.ok(rec.at >= at);
  const sr = calls.find(c => c[0] === 'systemd-run');
  assert.ok(sr.includes('--on-calendar') && sr.slice(-5).join(' ') === 'node dc.js resume -C /w');
  assert.ok(comeback.pending({ cwd: '/w', home }));
  assert.strictEqual(comeback.cancel({ cwd: '/w', home, run }), true);
  assert.deepStrictEqual(calls.at(-1).slice(0, 3), ['systemctl', '--user', 'stop']);
  assert.strictEqual(comeback.pending({ cwd: '/w', home }), null);
  fs.rmSync(home, { recursive: true, force: true });
});

test('comeback: falls back to a detached waiter where there is no scheduler', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const comeback = require('../src/cli/comeback');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-cb-')); let spawned;
  const spawn = (b, a, o) => { spawned = { b, a, o }; return { pid: 4242, unref() {}, on() {} }; };
  const rec = comeback.schedule({ cwd: '/w', at: Date.now() + 1000, home, env: { PATH: '' }, platform: 'freebsd', run: () => ({ status: 1 }), spawn, argv: ['node', 'dc.js', 'resume', '-C', '/w'] });
  assert.strictEqual(rec.kind, 'waiter');
  assert.ok(spawned.o.detached && spawned.a.includes('--at'));
  assert.strictEqual(spawned.o.env.DUALCODE_COMEBACK, '1');
  fs.rmSync(home, { recursive: true, force: true });
});

test('notify: the terminal\'s own notification inside a terminal, the system one outside', () => {
  const { notify, osc } = require('../src/cli/notify');
  const out = [];
  assert.strictEqual(notify('Done', 'fix the navbar', { env: { VTE_VERSION: '7600' }, write: s => out.push(s) }), 'vte');
  assert.strictEqual(out[0], osc('vte', 'Done', 'fix the navbar'));
  assert.match(out[0], /^\x1b\]777;notify;Done;fix the navbar\x07$/);
  let sys = null;
  assert.strictEqual(notify('Done', 'x', { env: {}, write: null, platform: 'linux', spawn: (b, a) => { sys = [b, ...a]; return { on() {}, unref() {} }; } }), 'system');
  assert.strictEqual(sys[0], 'notify-send');
  assert.strictEqual(notify('Done', 'x', { setting: 'off', env: {} }), '');
});
