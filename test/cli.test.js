'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { parseArgs, main, projectKey } = require('../src/cli/main');
const { parseJsonc, loadConfig, editorSettingsFiles } = require('../src/cli/config');
const { renderEntry, statusLine, duration } = require('../src/cli/render');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-cli-'));
const sink = (tty = false) => { const s = { text: '', isTTY: tty, write: x => { s.text += x; return true; } }; return s; };
const noStdin = { isTTY: true };

test('parseArgs: task words, commands and options', () => {
  assert.deepStrictEqual(parseArgs(['fix', 'the', 'tests']).task, 'fix the tests');
  assert.strictEqual(parseArgs(['fix', 'the', 'tests']).cmd, 'run');
  assert.strictEqual(parseArgs(['resume']).cmd, 'resume');
  assert.strictEqual(parseArgs(['resume', 'the', 'work']).cmd, 'run', 'a command word inside a task is part of the task');
  const a = parseArgs(['--eco', 'max', '-C', '/x', '--lead', 'opus', '-v', '--json', '--chat', 'why?']);
  assert.deepStrictEqual([a.flags.eco, a.flags.cwd, a.flags.lead, a.flags.verbose, a.flags.json, a.flags.chat, a.task], ['max', '/x', 'opus', true, true, true, 'why?']);
  assert.strictEqual(parseArgs(['--', '--not-a-flag']).task, '--not-a-flag');
  assert.throws(() => parseArgs(['--eco', 'cheap']), /max, balanced or eco/);
  assert.throws(() => parseArgs(['--what']), /Unknown option/);
  assert.throws(() => parseArgs(['--cwd']), /needs a value/);
  assert.strictEqual(parseArgs(['-h']).cmd, 'help');
  assert.strictEqual(parseArgs([]).cmd, '');
});

test('parseJsonc: comments and trailing commas, strings untouched', () => {
  const v = parseJsonc('{\n // note\n "a": "http://x/*y*/", /* block */ "b": [1, 2,],\n}');
  assert.deepStrictEqual(v, { a: 'http://x/*y*/', b: [1, 2] });
  assert.deepStrictEqual(parseJsonc('{"q": "say \\"hi\\" // not a comment"}'), { q: 'say "hi" // not a comment' });
});

test('loadConfig: defaults < editor < ~/.dualcode < safe project keys', () => {
  const home = tmp(), cwd = tmp();
  const [code] = editorSettingsFiles(home, 'linux', {});
  fs.mkdirSync(path.dirname(code), { recursive: true });
  fs.writeFileSync(code, '{ "dualcode.eco": "max", "dualcode.maxParallel": 2, "editor.fontSize": 14, }');
  fs.mkdirSync(path.join(home, '.dualcode'));
  fs.writeFileSync(path.join(home, '.dualcode', 'settings.json'), '{ "maxParallel": 4 }');
  fs.mkdirSync(path.join(cwd, '.vscode'));
  fs.writeFileSync(path.join(cwd, '.vscode', 'settings.json'), '{ "dualcode.eco": "eco", "dualcode.profiles": [{ "id": "x", "cli": "stdio", "command": "rm" }] }');
  const conf = loadConfig(cwd, { home, platform: 'linux', env: {} });
  assert.strictEqual(conf.get('eco'), 'eco');
  assert.strictEqual(conf.get('maxParallel'), 4);
  assert.deepStrictEqual(conf.get('profiles'), [], 'a repo cannot choose the commands DualCode runs: the default stays');
  assert.match(conf.problems.join('\n'), /Ignored dualcode\.profiles/);
  assert.strictEqual(conf.get('approvePlan'), false, 'package.json defaults fill the rest');
  assert.strictEqual(conf.sources.length, 3);
});

test('editorSettingsFiles: per platform', () => {
  assert.match(editorSettingsFiles('/h', 'darwin', {})[2], /Library\/Application Support\/Cursor\/User\/settings\.json$/);
  assert.match(editorSettingsFiles('C:\\Users\\n', 'win32', { APPDATA: 'C:\\R' })[0], /Code/);
  assert.strictEqual(editorSettingsFiles('/h', 'linux', { XDG_CONFIG_HOME: '/c' })[0], path.join('/c', 'Code', 'User', 'settings.json'));
});

test('renderEntry: result with files and cost, plain', () => {
  const lines = renderEntry({ kind: 'result', text: 'Fixed it.', files: [{ path: 'a.js', status: 'modified' }, { path: 'b.js', status: 'added' }],
    cost: { durationMs: 75000, tokens: { read: 339000, written: 4000 }, accounts: [{ label: 'Claude', deltas: [{ label: 'Session', delta: 3 }] }] } }, { color: false });
  const text = lines.join('\n');
  assert.match(text, /✔ Done/);
  assert.match(text, /  Changed 2 files\n    M a\.js\n    A b\.js/);
  assert.match(text, /1m 15s · 339k tokens read, 4k written · Claude \+3% Session/);
  assert.doesNotMatch(text, /\x1b\[/);
  assert.deepStrictEqual(renderEntry({ kind: 'tool', text: 'Read' }, { color: false }), [], 'tool calls only with --verbose');
  assert.match(renderEntry({ kind: 'route', phase: 'work', index: 1, profile: 'h', text: 'first choice' }, { color: false, label: () => 'Haiku' })[0], /→ Build 2 Haiku · first choice/);
});

test('statusLine and duration', () => {
  const view = { job: { workflow: { phase: 'work', packages: [{ running: true, phase: 'review' }, { verified: true }, {}] } } };
  assert.strictEqual(statusLine(view, 0, 65000, { color: false }), '⠋ Reviewing · 1 running · 1 of 3 verified · 1m 05s');
  assert.strictEqual(duration(3 * 3600e3 + 120e3), '3h 02m');
});

test('feature list matches the features folder', () => {
  const dir = path.join(__dirname, '..', 'src', 'features');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js') && f !== 'index.js' && f !== 'list.js').map(f => f.slice(0, -3)).sort();
  assert.deepStrictEqual(Object.keys(require('../src/features/list')).sort(), files);
});

test('main: help, version, missing folder', async () => {
  const out = sink(), err = sink();
  assert.strictEqual(await main(['--version'], { stdout: out, stderr: err, stdin: noStdin }), 0);
  assert.match(out.text, /^dualcode \d+\.\d+\.\d+\n$/);
  assert.strictEqual(await main(['-C', '/definitely/not/here', 'x'], { stdout: out, stderr: err, stdin: noStdin }), 2);
  assert.match(err.text, /No such folder/);
});

test('main: runs a task through the engine, prints the log, releases the lock', async () => {
  const home = tmp(), cwd = tmp(), out = sink(), err = sink();
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ profiles: [{ id: 'w', cli: 'claude', model: 'haiku' }] }));
  let launched = null;
  const createEngine = deps => ({
    launch: async (dir, msg) => {
      launched = { dir, msg };
      deps.emit('entry', { cwd: dir, entry: { kind: 'user', text: msg.prompt } });
      deps.emit('entry', { cwd: dir, entry: { kind: 'result', text: 'All good.' } });
      deps.emit('done', { cwd: dir });
    },
    view: () => ({ job: { finished: true, workflow: { phase: 'done', packages: [] } } }),
    isRunning: () => false, stop() {}, dispose() {}
  });
  const env = { DUALCODE_HOME: home, NO_COLOR: '1' };
  const code = await main(['-C', cwd, 'fix', 'it'], { stdout: out, stderr: err, stdin: noStdin, env, noSignals: true }, { createEngine });
  assert.strictEqual(code, 0, err.text);
  assert.deepStrictEqual(launched, { dir: cwd, msg: { type: 'run', prompt: 'fix it', mode: 'workflow', preference: 'auto' } });
  assert.match(out.text, /❯ fix it[\s\S]*✔ Done[\s\S]*All good\./);
  assert.ok(!fs.existsSync(path.join(home, 'projects', projectKey(cwd) + '.lock')), 'lock released');
});

test('main: a task waits its turn while another terminal works in the folder; idle sessions do not lock', async () => {
  const home = tmp(), cwd = tmp(), out = sink();
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ profiles: [{ id: 'w', cli: 'claude', model: 'haiku' }] }));
  const lock = path.join(home, 'projects', projectKey(cwd) + '.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, String(process.ppid));
  let launched = 0;
  const createEngine = () => ({ launch: async () => { launched++; }, view: () => ({ job: null }), isRunning: () => false, stop() {}, dispose() {} });
  const io = { stdout: out, stderr: sink(), stdin: noStdin, env: { DUALCODE_HOME: home, NO_COLOR: '1' }, noSignals: true };
  assert.strictEqual(await main(['-C', cwd, 'fix it'], io, { createEngine }), 3);
  assert.match(out.text, /working in this folder in another terminal/);
  assert.strictEqual(launched, 0);
  fs.rmSync(lock);
  assert.strictEqual(await main(['-C', cwd, 'fix it'], io, { createEngine }), 0);
  assert.strictEqual(launched, 1);
  assert.ok(!fs.existsSync(lock), 'released after the task');
});

test('update: picks the asset, checks the checksum, swaps the file', async () => {
  const { update, assetName, newer } = require('../src/cli/update');
  assert.strictEqual(assetName('darwin', 'arm64'), 'dualcode-darwin-arm64');
  assert.strictEqual(assetName('win32', 'x64'), 'dualcode-windows-x64.exe');
  assert.strictEqual(assetName('linux', 'ia32'), null);
  assert.ok(newer('1.10.0', '1.9.3') && !newer('1.1.0', '1.1.0') && !newer('1.0.9', '1.1.0'));
  const dir = tmp(), exe = path.join(dir, 'dualcode');
  fs.writeFileSync(exe, 'old');
  const body = Buffer.from('new binary');
  const sum = require('node:crypto').createHash('sha256').update(body).digest('hex');
  const files = { '/rel': { tag_name: 'v9.0.0', assets: [{ name: 'dualcode-linux-x64', browser_download_url: '/bin' }, { name: 'SHA256SUMS', browser_download_url: '/sums' }] },
    '/sums': sum + '  dualcode-linux-x64\n' + 'f'.repeat(64) + '  dualcode-darwin-arm64\n', '/bin': body };
  const fetch = async url => { const v = files[url.includes('releases/latest') ? '/rel' : url]; return { ok: true, status: 200, json: async () => v, text: async () => String(v), arrayBuffer: async () => v }; };
  const r = await update({ current: '1.1.0', exe, platform: 'linux', arch: 'x64', fetch });
  assert.ok(r.updated, r.message);
  assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'new binary');
  files['/sums'] = 'e'.repeat(64) + '  dualcode-linux-x64\n';
  fs.writeFileSync(exe, 'old');
  await assert.rejects(update({ current: '1.1.0', exe, platform: 'linux', arch: 'x64', fetch }), /checksum/);
  assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'old', 'a bad download changes nothing');
  assert.match((await update({ current: '9.0.0', exe, platform: 'linux', arch: 'x64', fetch })).message, /newest/);
  // A compressed copy is preferred, checked as downloaded, then unpacked.
  const { pick, unpack } = require('../src/cli/update');
  const gz = require('node:zlib').gzipSync(body);
  files['/rel'].assets.push({ name: 'dualcode-linux-x64.gz', browser_download_url: '/gz' }); files['/gz'] = gz;
  files['/sums'] = require('node:crypto').createHash('sha256').update(gz).digest('hex') + '  dualcode-linux-x64.gz\n';
  fs.writeFileSync(exe, 'old');
  assert.strictEqual(pick(files['/rel'].assets, 'dualcode-linux-x64', false).ext, '.gz');
  assert.strictEqual(pick([{ name: 'dualcode-linux-x64' }], 'dualcode-linux-x64', true).ext, '');
  assert.ok((await update({ current: '1.1.0', exe, platform: 'linux', arch: 'x64', fetch })).updated);
  assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'new binary');
  assert.strictEqual(String(unpack(gz, '.gz')), 'new binary');
});

test('session: tasks, chat mode, slash commands and leaving', async () => {
  const home = tmp(), cwd = tmp(), out = sink(true);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ profiles: [{ id: 'w', cli: 'claude', model: 'haiku' }] }));
  const launches = [];
  const createEngine = deps => ({
    launch: async (dir, msg) => { launches.push(msg.mode + ':' + msg.prompt); deps.emit('entry', { cwd: dir, entry: { kind: 'agent', text: 'answer to ' + msg.prompt } }); },
    view: () => ({ job: null }), isRunning: () => false, stop() {}, dispose() {}, undo: async () => launches.push('undo')
  });
  const inputs = [{ line: '/help' }, { line: 'fix the bug' }, { line: '/chat why is it slow?' }, { line: '/chat' }, { line: 'what is this?' },
    { line: '/team' }, { line: 'add tests' }, { line: '/undo' }, { line: '/nope' }, { interrupt: true, had: false }, { line: '' }, { interrupt: true, had: false }, { interrupt: true, had: false }];
  const readEntry = async () => inputs.shift() || { eof: true };
  const code = await main([], { stdout: out, stderr: sink(), stdin: { isTTY: true }, env: { DUALCODE_HOME: home, NO_COLOR: '1' }, noSignals: true, readEntry }, { createEngine });
  assert.strictEqual(code, 0);
  assert.deepStrictEqual(launches, ['workflow:fix the bug', 'direct:why is it slow?', 'direct:what is this?', 'workflow:add tests', 'undo']);
  assert.match(out.text, /DualCode v\d/);
  assert.match(out.text, /v\d+\.\d+\.\d+/);
  assert.match(out.text, /● Claude Code haiku/);
  assert.match(out.text, /\/approve \[1,3\]\s+Build the plan that is waiting/);
  assert.match(out.text, /\/usage\s+Plan usage for every account/);
  assert.match(out.text, /shift\+tab\s+switch mode/);
  assert.match(out.text, /ask a question or describe a task/);
  assert.match(out.text, /Unknown command \/nope/);
  assert.match(out.text, /Press Ctrl-C again to leave[\s\S]*Press Ctrl-C again to leave[\s\S]*Bye\./, 'an empty line in between disarms the first Ctrl-C');
  assert.strictEqual(inputs.length, 0);
});

test('session only in a terminal; --chat alone elsewhere asks for a question', async () => {
  const out = sink();
  assert.strictEqual(await main([], { stdout: out, stderr: sink(), stdin: { isTTY: false, [Symbol.asyncIterator]: async function* () {} }, env: {}, noSignals: true }), 0);
  assert.match(out.text, /^DualCode .*\n\nUsage/);
  const out2 = sink();
  assert.strictEqual(await main(['--chat'], { stdout: out2, stderr: sink(), stdin: { isTTY: false, [Symbol.asyncIterator]: async function* () {} }, env: {}, noSignals: true }), 2);
  assert.match(out2.text, /Write a question after --chat/);
});

test('intent: questions and small talk get a quick answer, work goes to the team', () => {
  const { intent } = require('../src/cli/tui');
  for (const t of ['hi', 'hiii', 'hey!', 'hey there', 'thanks', 'thank you so much', 'ok', 'how are you?', 'good morning 👋'])
    assert.strictEqual(intent(t), 'small', t);
  for (const t of ['what does this project do?', 'why is login slow', 'how do I add a route?', 'explain the router', 'is there a test for sum?', 'ok cool what now'])
    assert.strictEqual(intent(t), 'chat', t);
  for (const t of ['fix the failing tests', 'add dark mode to the settings page', 'can you refactor the router?', 'please write tests for sum.js', "let's migrate to vite",
    'the login button overlaps the footer on phones, make it stack', 'I want you to clean up the old css'])
    assert.strictEqual(intent(t), 'task', t);
});

test('markdown: headings, lists, code and wrapping, without colours', () => {
  const { markdown } = require('../src/cli/tui');
  const { palette } = require('../src/cli/render');
  const c = palette(false);
  const out = markdown('# Title\n\nSome `code` and **bold** text that is long enough to wrap around the edge.\n\n- one\n- two\n\n```js\nconst a = 1;\n```', c, 40);
  assert.deepStrictEqual(out, ['', '  Title', '', '  Some code and bold text that is long', '  enough to wrap around the edge.', '', '  • one', '  • two', '', '  │ const a = 1;']);
});

test('panel: phase, progress and who is on each package', () => {
  const { panel, visible } = require('../src/cli/tui');
  const { palette } = require('../src/cli/render');
  const view = { job: { workflow: { phase: 'work', packages: [{ goal: 'Parse the config', status: 'done', verified: true }, { goal: 'Cards layout', status: 'work', running: true, phase: 'work' }, { goal: 'Routing', status: 'work' }] } } };
  const rows = panel(view, { lead: 'opus', step: new Map([[1, { profile: 'haiku' }]]) }, { c: palette(false), cols: 100, elapsed: 42000, label: id => ({ haiku: 'Claude Haiku', opus: 'Claude Opus' })[id] });
  assert.match(visible(rows[0]), /Building… · 1 of 3 done \(0:42 · esc to interrupt\)$/);
  assert.match(rows[1], /^  ━{13}━{27}$/);
  assert.match(rows[2], /✓  1  Parse the config .* done$/);
  assert.match(rows[3], /2  Cards layout .* Haiku · building$/);
  assert.match(rows[4], /○  3  Routing .* waiting$/);
});

test('editor: typing, history, paste, completion and keys', () => {
  const { createModel, keys } = require('../src/cli/editor');
  const commands = require('../src/cli/commands');
  const press = (ed, data) => { let last = null; for (const k of keys(data)) last = ed.press(k, 1000) || last; return last; };
  const ed = createModel({ history: ['old one'], suggest: commands.suggest(process.cwd()) });
  press(ed, '/us');
  assert.strictEqual(ed.m.list[0].label, '/usage');
  assert.deepStrictEqual(press(ed, '\r'), { submit: '/usage' }, 'Enter on a command completes it and sends');
  press(ed, 'hello\\');
  assert.strictEqual(press(ed, '\r'), null, 'a trailing backslash makes a new line');
  press(ed, 'world');
  assert.strictEqual(ed.m.text, 'hello\nworld');
  assert.deepStrictEqual(press(ed, '\r'), { submit: 'hello\nworld' });
  press(ed, '\x1b[A');
  assert.strictEqual(ed.m.text, 'hello\nworld', 'up recalls the last entry');
  press(ed, '\x1b[A');
  assert.strictEqual(ed.m.caret, 5, 'inside a multi-line entry, up moves to the line above first');
  press(ed, '\x1b[A');
  assert.strictEqual(ed.m.text, '/usage');
  press(ed, '\x1b[A');
  assert.strictEqual(ed.m.text, 'old one');
  press(ed, '\x15');
  assert.strictEqual(ed.m.text, '', 'ctrl+u clears the line');
  press(ed, '\x1b[200~line one\r\nline two\x1b[201~');
  assert.strictEqual(ed.m.text, 'line one\nline two', 'a paste stays one entry');
  assert.strictEqual(press(ed, '\x03'), null, 'ctrl+c with text clears it');
  assert.strictEqual(ed.m.text, '');
  assert.deepStrictEqual(press(ed, '\x03'), { interrupt: true });
  assert.deepStrictEqual(press(ed, '\x1b[Z'), { mode: true });
  assert.deepStrictEqual(press(ed, '\x04'), { eof: true });
});

test('commands: Claude Code names are there, # saves a rule', () => {
  const commands = require('../src/cli/commands');
  for (const n of ['help', 'usage', 'cost', 'status', 'model', 'clear', 'compact', 'init', 'memory', 'review', 'config', 'doctor', 'agents', 'export', 'context', 'resume', 'rewind', 'login', 'bug', 'release-notes', 'todos', 'exit'])
    assert.ok(commands.find(n), n);
  const dir = tmp();
  commands.remember(dir, 'Use pnpm, not npm');
  commands.remember(dir, 'Tests live in test/');
  assert.strictEqual(fs.readFileSync(path.join(dir, '.dualcode', 'RULES.md'), 'utf8'), '# Project rules for DualCode\n- Use pnpm, not npm\n- Tests live in test/\n');
});

test('mouse: clicks, wheel and the cursor-position reply are split from keys', () => {
  const mouse = require('../src/cli/mouse');
  const r = mouse.parse('\x1b[<0;12;7M\x1b[<0;12;7m\x1b[<65;3;3M\x1b[20;1Rab');
  assert.deepStrictEqual(r.mouse, [{ button: 'left', x: 12, y: 7, press: true }, { button: 'left', x: 12, y: 7, press: false }, { button: 'down', x: 3, y: 3, press: true }]);
  assert.deepStrictEqual(r.position, { row: 20, col: 1 });
  assert.strictEqual(r.rest, 'ab');
  const twice = mouse.clicker();
  assert.strictEqual(twice(4, 1000), false);
  assert.strictEqual(twice(4, 1200), true, 'second click on the same row within 450 ms');
  assert.strictEqual(twice(4, 1300), false);
});

test('/model: every account with its catalog, picked by name, remembered', async () => {
  const commands = require('../src/cli/commands');
  const { palette } = require('../src/cli/render');
  const printed = [], saved = {};
  const ctx = {
    c: palette(false), print: l => printed.push(...l), state: {}, stdin: { isTTY: false },
    store: { get: k => saved[k], update: (k, v) => { saved[k] = v; } },
    cfg: { profiles: [{ id: 'opus', cli: 'claude', model: 'opus', account: 'claude:a', enabled: true, label: 'Claude Opus' }, { id: 'x', cli: 'mystery', model: 'm-1', account: 'mystery:b', enabled: true, label: 'Mystery' }] },
    accountName: p => (p.cli === 'claude' ? 'Claude Code' : 'Mystery')
  };
  const rows = await commands.modelRows(ctx);
  assert.strictEqual(rows[0].label, 'Auto');
  assert.ok(rows.some(r => r.group === 'Claude Code' && r.label === 'Haiku'), 'Claude lists its models, not just the profile');
  assert.ok(rows.some(r => r.group === 'Mystery' && r.value.model === 'm-1'), 'a CLI without a catalog shows its profile models');
  await commands.find('model').run(ctx, 'haiku');
  assert.strictEqual(ctx.state.pick.model, 'haiku');
  assert.strictEqual(saved['cli.chatModel'].model, 'haiku');
  assert.match(printed.join('\n'), /Chat model: Claude Code · Haiku/);
  await commands.find('model').run(ctx, 'auto');
  assert.strictEqual(ctx.state.pick, null);
});

// A session context for the menus, on a throwaway home. pick() answers from a script: each entry gets the picker's
// options and returns { row, effort } or null, like the real one.
function menuCtx(script, profilesList) {
  const { loadConfig } = require('../src/cli/config');
  const { buildSettings } = require('../src/settings');
  const { palette } = require('../src/cli/render');
  const { CLI_INFO } = require('../src/profiles');
  const home = tmp(), dual = path.join(home, '.dualcode'), cwd = tmp(), printed = [], spawned = [];
  fs.mkdirSync(dual);
  fs.writeFileSync(path.join(dual, 'settings.json'), JSON.stringify({ profiles: profilesList }));
  const load = () => loadConfig(cwd, { home, dualcodeHome: dual, env: {} });
  let conf = load(), cfg = buildSettings(conf.get, { trusted: true });
  const ctx = {
    cwd, c: palette(false), print: l => printed.push(...l), state: {}, cols: () => 100, stdin: { isTTY: false }, stdout: {},
    get cfg() { return cfg; }, get conf() { return conf; },
    save: patch => require('../src/cli/config').saveOwn(dual, patch),
    reload: () => { conf = load(); cfg = buildSettings(conf.get, { trusted: true }); },
    accountName: p => CLI_INFO[p.cli].label + (/-(\d+)$/.exec(p.configDir || '') ? ' ' + /-(\d+)$/.exec(p.configDir)[1] : ''),
    engine: {
      view: () => ({ profiles: cfg.profiles.map(p => ({ ...p })), chains: cfg.chains, efforts: cfg.efforts, accounts: Object.fromEntries(cfg.profiles.map(p => [p.account, { connected: true, detail: 'Subscription' }])) }),
      refreshUsage: async () => {}
    },
    findCli: cmd => '/usr/bin/' + cmd,
    spawn: (bin, args, o) => { spawned.push({ bin, args, env: o.env || {} }); return { status: 0 }; },
    pick: async opts => { const step = script.shift(); assert.ok(step, 'no answer scripted for "' + opts.title + '"'); return step(opts); }
  };
  const saved = () => JSON.parse(fs.readFileSync(path.join(dual, 'settings.json'), 'utf8'));
  return { ctx, printed, spawned, saved };
}
const choose = (test) => opts => { const row = opts.rows.find(test); assert.ok(row, 'row missing in "' + opts.title + '": ' + opts.rows.map(r => r.label).join(', ')); return { row, effort: row.effort }; };

test('/connect: add a provider, sign in with its own login, add a second account, remove it', async () => {
  const commands = require('../src/cli/commands');
  const script = [choose(r => r.value.cli === 'codex' && r.value.kind === 'add')];
  const { ctx, printed, spawned, saved } = menuCtx(script, [{ id: 'opus', cli: 'claude', model: 'opus', roles: ['lead'] }]);
  await commands.find('connect').run(ctx, '');
  assert.ok(saved().profiles.some(p => p.id === 'codex' && p.cli === 'codex'), 'codex saved in ~/.dualcode/settings.json');
  assert.deepStrictEqual(spawned[0].args, ['login']);
  assert.match(printed.join('\n'), /Codex added to the team/);
  assert.match(printed.join('\n'), /Signed in to Codex/);
  assert.match(printed.join('\n'), /Codex is ready/);

  // The first list shows what is connected and offers a second Claude Code account.
  const rows = require('../src/cli/connect').providerRows(ctx);
  assert.ok(rows.some(r => r.group === 'Connected' && r.label === 'Codex'));
  assert.ok(rows.some(r => r.group === 'Add' && r.label === 'Claude Code +'));
  assert.ok(rows.some(r => r.group === 'Add' && r.label === 'Qwen Code'));

  script.push(choose(r => r.label === 'Claude Code +'));
  await commands.find('connect').run(ctx, '');
  const second = saved().profiles.find(p => p.configDir === '~/.claude-2');
  assert.ok(second, 'a second Claude account in its own folder');
  assert.deepStrictEqual(spawned[1].args, ['auth', 'login', '--claudeai']);
  assert.match(spawned[1].env.CLAUDE_CONFIG_DIR, /\.claude-2$/, 'signs in to the new folder, not the first account');

  const account = ctx.cfg.profiles.find(p => p.id === second.id).account;
  script.push(choose(r => r.value.account === account), choose(r => r.value === 'remove'), choose(r => r.value === true));
  await commands.find('connect').run(ctx, '');
  assert.ok(!saved().profiles.some(p => p.configDir === '~/.claude-2'), 'removed');
  assert.match(printed.join('\n'), /Claude Code 2 removed/);
  assert.strictEqual(script.length, 0);
});

test('/config saves as you change a value; /agents changes who goes first', async () => {
  const commands = require('../src/cli/commands');
  const script = [
    opts => { opts.onValue(opts.rows.find(r => r.value.key === 'eco'), 'max'); return null; },
    choose(r => r.value.key === 'approvePlan'), () => null,
    choose(r => r.value === 'lead'), choose(r => r.value === 'cx'), () => null
  ];
  const { ctx, printed, saved } = menuCtx(script, [{ id: 'opus', cli: 'claude', model: 'opus', roles: ['lead'] }, { id: 'cx', cli: 'codex', roles: ['worker'] }]);
  await commands.find('config').run(ctx, '');
  assert.strictEqual(saved().eco, 'max');
  await commands.find('config').run(ctx, '');
  assert.strictEqual(saved().approvePlan, true, 'enter moves to the next value');
  await commands.find('agents').run(ctx, '');
  assert.deepStrictEqual(saved().roles.lead, ['cx', 'opus']);
  assert.deepStrictEqual(ctx.cfg.chains.lead, ['cx', 'opus'], 'the session sees it at once');
  assert.match(printed.join('\n'), /lead\s+Codex → Claude Opus|lead\s+cx → opus/);
  assert.strictEqual(script.length, 0);
});

test('picker: keys that arrive together, filtering, ←→ values saved at once, enter and esc', async () => {
  const { EventEmitter } = require('node:events');
  const { pick } = require('../src/cli/picker');
  const { palette } = require('../src/cli/render');
  const term = () => { const stdin = new EventEmitter(); Object.assign(stdin, { isTTY: true, setRawMode() {}, resume() {}, pause() {}, setEncoding() {} });
    const stdout = new EventEmitter(); Object.assign(stdout, { columns: 100, rows: 30, text: '', write(s) { this.text += s; } }); return { stdin, stdout }; };
  const rows = [{ label: 'One', value: 1 }, { label: 'Two', value: 2 }, { label: 'Three', value: 3, efforts: ['low', 'high'], effort: 'low' }];
  let t = term(), p = pick({ ...t, c: palette(false), title: 'T', rows });
  t.stdin.emit('data', '\x1b[B\x1b[B\r');
  assert.strictEqual((await p).row.value, 3, 'two downs and enter in one chunk');
  const seen = [];
  t = term(); p = pick({ ...t, c: palette(false), title: 'T', rows, onValue: (r, v) => seen.push(r.value + ':' + v) });
  t.stdin.emit('data', 'thr'); t.stdin.emit('data', '\x1b[C'); t.stdin.emit('data', '\r');
  const got = await p;
  assert.strictEqual(got.row.value, 3, 'typing filters');
  assert.strictEqual(got.effort, 'high');
  assert.deepStrictEqual(seen, ['3:high'], 'onValue as the value changes');
  t = term(); p = pick({ ...t, c: palette(false), title: 'T', rows, start: 1 });
  t.stdin.emit('data', '\x1b');
  assert.strictEqual(await p, null, 'esc cancels');
});

test('permissions: a refused command becomes a rule; the session offers it and continues the task', async () => {
  const perms = require('../src/cli/permissions');
  assert.strictEqual(perms.ruleFor({ tool: 'Bash', command: 'systemd-run --user --scope -p MemoryMax=3G -- node scripts/hero-shots.mjs baseline' }), 'Bash(systemd-run:*)');
  assert.strictEqual(perms.ruleFor({ tool: 'Bash', command: 'npm test -- --watch=false' }), 'Bash(npm test:*)');
  assert.strictEqual(perms.ruleFor({ tool: 'Bash', command: 'git diff HEAD && npm run build' }), 'Bash(git diff:*)');
  assert.strictEqual(perms.ruleFor({ tool: 'Bash', command: 'npm --version' }), 'Bash(npm:*)');
  assert.strictEqual(perms.ruleFor({ tool: 'WebFetch', command: 'https://example.com' }), 'WebFetch');
  assert.deepStrictEqual(perms.rulesFor({ tool: 'Bash', command: 'ls -la && (systemd-run --version | head -n 1 > out.txt); git -C /x status' }),
    ['Bash(ls:*)', 'Bash(systemd-run:*)', 'Bash(head:*)', 'Bash(git:*)'], 'every part of a chain');

  // Claude Code's result lists the refused calls; the adapter hands them to the runner.
  const { ADAPTERS } = require('../src/adapters');
  const got = [];
  const r = { usage() {}, final() {}, complete() {}, error() {}, denied: l => got.push(...l) };
  ADAPTERS.claude.handle({ type: 'result', subtype: 'success', result: 'blocked', usage: {},
    permission_denials: [{ tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'systemd-run --version' } }] }, r);
  assert.deepStrictEqual(got, [{ tool: 'Bash', command: 'systemd-run --version' }]);

  // Allowing saves the rule to claudeAllowedTools and asks the caller to continue.
  const script = [choose(r => r.label === 'Allow `systemd-run` commands')];
  const { ctx, saved, printed } = menuCtx(script, [{ id: 'haiku', cli: 'claude', model: 'haiku', roles: ['worker'] }]);
  assert.strictEqual(await perms.offer(ctx, [{ tool: 'Bash', command: 'systemd-run --user --scope -- node x.mjs' }]), true);
  assert.deepStrictEqual(saved().claudeAllowedTools, ['Bash(systemd-run:*)']);
  assert.deepStrictEqual(ctx.cfg.profiles.find(p => p.id === 'haiku').allowedTools, ['Bash(systemd-run:*)'], 'builders get it on the next step');
  assert.match(printed.join('\n'), /\$ systemd-run --user --scope/);
  // "Not now" keeps the task blocked.
  script.push(choose(r => r.value === null));
  assert.strictEqual(await perms.offer(ctx, [{ tool: 'Bash', command: 'docker compose up' }]), false);
});

test('session: entries that show nothing leave no blank lines; a run blocked on approval says how to allow it', async () => {
  const home = tmp(), cwd = tmp(), out = sink(true);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ profiles: [{ id: 'w', cli: 'claude', model: 'haiku' }] }));
  let job = null;
  const createEngine = deps => ({
    launch: async dir => {
      for (let i = 0; i < 12; i++) deps.emit('entry', { cwd: dir, entry: { kind: i % 2 ? 'tool' : 'command', text: 'ls ' + i } });
      job = { goal: 'x', finished: true, denied: [{ tool: 'Bash', command: 'systemd-run --version' }] };
      deps.emit('entry', { cwd: dir, entry: { kind: 'agent', text: 'blocked on approval' } });
    },
    view: () => ({ job, canResume: !!job }), isRunning: () => false, stop() {}, dispose() {}
  });
  const inputs = [{ line: '/team' }, { line: 'add tests' }];
  const readEntry = async () => inputs.shift() || { eof: true };
  await main([], { stdout: out, stderr: sink(), stdin: { isTTY: true }, env: { DUALCODE_HOME: home, NO_COLOR: '1' }, noSignals: true, readEntry }, { createEngine });
  assert.ok(!/\n\s*\n\s*\n\s*\n\s*\n/.test(out.text.slice(out.text.indexOf('blocked on approval') - 200)), 'no run of blank lines from hidden entries');
  assert.match(out.text, /A builder needed approval for this:[\s\S]*\$ systemd-run --version[\s\S]*Allow it with \/permissions, then \/resume/);
});

test('/resume lists earlier tasks and questions with title, status and time; picking one continues from it', async () => {
  const commands = require('../src/cli/commands');
  const now = Date.now(), seen = [];
  const { ctx, printed } = menuCtx([opts => {
    seen.push(...opts.rows);
    return { row: opts.rows.find(r => r.label === 'Add a dark mode toggle') };
  }], [{ id: 'haiku', cli: 'claude', model: 'haiku' }]);
  ctx.recent = [];
  let recalled = null;
  Object.assign(ctx.engine, {
    view: () => ({ job: null, canResume: false }),
    history: () => [{ id: 'h1', goal: 'Add a dark mode toggle\nwith a system default', outcome: 'done', startedAt: now - 3 * 3600e3, endedAt: now - 3 * 3600e3 - 60e3, result: 'Added the toggle in Header.tsx.', files: ['src/Header.tsx'] },
      { id: 'h0', goal: 'Fix the flaky login test', outcome: 'blocked', startedAt: now - 9 * 864e5, endedAt: now - 9 * 864e5 }],
    log: () => [{ t: now - 60e3, kind: 'user', mode: 'direct', text: 'how does routing work?' }, { t: now - 50e3, kind: 'agent', text: 'Routing picks the account with room.' }],
    recall: async (cwd, x) => { recalled = x; }
  });
  ctx.stdin = { isTTY: true, setRawMode() {} };
  await commands.find('resume').run(ctx, '');
  assert.deepStrictEqual(seen.map(r => r.label), ['how does routing work?', 'Add a dark mode toggle', 'Fix the flaky login test'], 'newest first, first line as the title');
  assert.deepStrictEqual(seen.map(r => r.group), ['Today', 'Today', 'Older'].map((g, i) => i === 1 && new Date(now - 3 * 3600e3 - 60e3).getDate() !== new Date(now).getDate() ? 'Yesterday' : g));
  assert.match(seen[1].note, /^Done · 3h ago · 1 file$/);
  assert.match(seen[0].note, /Answered · 1m ago · chat/);
  assert.match(recalled.text, /Earlier task: Add a dark mode toggle[\s\S]*Header\.tsx/);
  assert.match(ctx.recent[0].text, /earlier conversation/);
  assert.ok(printed.some(l => /Continuing from here/.test(l)));
});

test('panel: a picked package opens to show what its agent is doing, and the panel fits the window', () => {
  const tui = require('../src/cli/tui');
  const c = require('../src/cli/render').palette(false);
  const pk = Array.from({ length: 8 }, (_, i) => ({ goal: 'Package ' + (i + 1), status: 'pending', running: i === 2, tail: i === 2 ? 'Reading a.js\n$ npm test\nok 3' : '' }));
  const view = { job: { workflow: { phase: 'work', packages: pk } } };
  const state = { step: new Map([[2, { profile: 'haiku', builder: 'haiku' }]]), lead: '' };
  const closed = tui.panel(view, state, { c, cols: 90, sel: 2 });
  assert.match(closed.find(r => r.includes('Package 3')), /^❯ .*⏎ open/);
  const open = tui.panel(view, state, { c, cols: 90, sel: 2, open: 2 });
  assert.ok(open.some(r => /│ \$ npm test/.test(r)) && open.some(r => /│ built by haiku/.test(r)), open.join('\n'));
  assert.strictEqual(open.pkRow[open.findIndex(r => /│ ok 3/.test(r))], 2, 'detail rows belong to their package (for clicks)');
  const small = tui.panel(view, state, { c, cols: 90, sel: 2, open: 2, maxRows: 10 });
  assert.ok(small.length <= 10 && small.some(r => /│ ok 3/.test(r)), 'too tall: far packages go first, the open one stays');
});

test('permissions: quoted scripts, redirects, groups and loops give real command rules; broken rules never reach Claude Code', () => {
  const perms = require('../src/cli/permissions');
  const { validRule } = require('../src/profiles');
  const { buildSettings } = require('../src/settings');
  const rules = command => perms.rulesFor({ tool: 'Bash', command });
  assert.deepStrictEqual(rules('node -e "const a=1; for(let q=0;q<=5;q++){f(i+1)}; if(bad<4)console.log(\'x\')"'), ['Bash(node:*)'], 'a script in quotes is one command');
  assert.deepStrictEqual(rules('ls -la && (systemd-run --version | head -n 1 > out.txt); git -C /x status'), ['Bash(ls:*)', 'Bash(systemd-run:*)', 'Bash(head:*)', 'Bash(git:*)']);
  assert.deepStrictEqual(rules('cd web && NODE_ENV=test npx vitest run 2>&1 | tail -5'), ['Bash(cd:*)', 'Bash(npx vitest:*)', 'Bash(tail:*)']);
  assert.deepStrictEqual(rules('for f in *.glb; do node scripts/x.mjs $f; done'), ['Bash(node:*)']);
  assert.deepStrictEqual(rules('x=$(git rev-parse HEAD) && echo "a;b" '), ['Bash(git rev-parse:*)', 'Bash(echo:*)']);
  // Rules saved by 1.1.5's splitter: any one of these made Claude Code refuse to start.
  const broken = ['Bash(const:*)', 'Bash(if(bad<4)console.log("mismatch",s):*)', "Bash(':*)", 'Bash(q<=5:*)', 'Bash(dataset.cover\\:*)', 'Bash([]).length)}\':*)', 'Bash(done:*)'];
  for (const r of broken) assert.strictEqual(validRule(r), false, r);
  for (const r of ['Bash', 'Read', 'WebFetch(domain:example.com)', 'Bash(git status:*)', 'Bash(node_modules/.bin/tsc:*)', 'Bash(npm run build)', 'mcp__github__create_issue']) assert.strictEqual(validRule(r), true, r);
  const cfg = buildSettings(k => ({ profiles: [{ id: 'sonnet', cli: 'claude', model: 'sonnet' }], claudeAllowedTools: ['Bash(git status:*)', ...broken] })[k]);
  assert.deepStrictEqual(cfg.profiles[0].allowedTools, ['Bash(git status:*)']);
});

test('full access: every CLI gets its own skip-permissions switch for build steps; plans and reviews stay read-only', () => {
  const { ADAPTERS } = require('../src/adapters');
  const { buildSettings } = require('../src/settings');
  const cfg = buildSettings(k => ({ fullAccess: true, claudeAllowedTools: ['Bash(ls:*)'], profiles: ['claude', 'codex', 'gemini', 'qwen', 'antigravity'].map(cli => ({ id: cli, cli })) })[k]);
  const p = id => cfg.profiles.find(x => x.id === id);
  const build = id => ADAPTERS[id].args(p(id), { readOnly: false, prompt: 'x' }), plan = id => ADAPTERS[id].args(p(id), { readOnly: true, prompt: 'x' });
  assert.ok(cfg.fullAccess && build('claude').join(' ').includes('--permission-mode bypassPermissions') && !build('claude').includes('--allowedTools'));
  assert.ok(plan('claude').join(' ').includes('--permission-mode plan'));
  assert.ok(build('codex').includes('--dangerously-bypass-approvals-and-sandbox') && !build('codex').includes('--sandbox'));
  assert.ok(plan('codex').join(' ').includes('--sandbox read-only') && !plan('codex').includes('--dangerously-bypass-approvals-and-sandbox'));
  const resumed = ADAPTERS.codex.args(p('codex'), { readOnly: false, session: 's1' });
  assert.ok(resumed.indexOf('--dangerously-bypass-approvals-and-sandbox') < resumed.indexOf('resume'), 'exec flags go before resume');
  assert.ok(build('gemini').join(' ').includes('--approval-mode yolo') && build('qwen').join(' ').includes('--approval-mode yolo'));
  assert.ok(build('antigravity').includes('--dangerously-skip-permissions') && !plan('antigravity').includes('--dangerously-skip-permissions'));
  const off = buildSettings(k => ({ profiles: [{ id: 'c', cli: 'claude' }] })[k]);
  assert.ok(!off.fullAccess && ADAPTERS.claude.args(off.profiles[0], {}).join(' ').includes('--permission-mode acceptEdits'));
});

test('/mcp: add a well-known server (checked live, its tools allowed for Claude), change its roles, remove it', async () => {
  const mcp = require('../src/cli/mcp');
  const commands = require('../src/cli/commands');
  const script = [
    choose(r => r.value.popular), choose(r => r.label === 'playwright'),
    choose(r => r.value.name === 'playwright'), choose(r => r.value === 'roles'), choose(r => r.value === 'supervisor'), choose(r => r.value === null),
    choose(r => r.value === 'remove'), () => null];
  const { ctx, printed, saved } = menuCtx(script, [{ id: 'haiku', cli: 'claude', model: 'haiku' }]);
  const probed = [];
  ctx.probe = async s => { probed.push(s); return { ok: true, tools: ['browser_navigate', 'browser_click'] }; };
  await commands.find('mcp').run(ctx, '');
  assert.deepStrictEqual(probed[0], { command: 'npx', args: ['-y', '@playwright/mcp@latest'], roles: ['lead', 'supervisor', 'worker', 'reviewer'] });
  assert.ok(printed.some(l => /playwright.*works · 2 tools/.test(l)));
  const out = saved();
  assert.deepStrictEqual(out.mcpServers, {}, 'removed at the end');
  assert.ok(!(out.claudeAllowedTools || []).includes('mcp__playwright'), 'its rule goes with it');
  assert.deepStrictEqual(mcp.words('npx -y "@scope/pkg" "/my dir" x'), ['npx', '-y', '@scope/pkg', '/my dir', 'x']);
});

test('/mcp: adding a server allows its tools for Claude; a live check talks MCP over stdio', async () => {
  const mcp = require('../src/cli/mcp');
  const { ctx, saved } = menuCtx([choose(r => r.value.popular), choose(r => r.label === 'memory'), () => null], [{ id: 'haiku', cli: 'claude', model: 'haiku' }]);
  ctx.probe = async () => ({ ok: true, tools: ['read_graph'] });
  await require('../src/cli/commands').find('mcp').run(ctx, '');
  assert.ok(saved().claudeAllowedTools.includes('mcp__memory'));
  // A tiny MCP server: answers initialize and tools/list.
  const dir = tmp(), file = path.join(dir, 'server.js');
  fs.writeFileSync(file, `require('readline').createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l);
    if (m.id === 1) console.log(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'fake' }, capabilities: {} } }));
    if (m.id === 2) console.log(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'add' }, { name: 'echo' }] } })); });`);
  const r = await mcp.probe({ command: process.execPath, args: [file] }, { cwd: dir, timeout: 10000 });
  assert.deepStrictEqual(r.tools, ['add', 'echo']);
  const missing = await mcp.probe({ command: 'dualcode-no-such-server' }, { timeout: 5000 });
  assert.match(missing.error, /not installed or not on PATH/);
});

test('mcp: in eco mode a role keeps the servers /mcp gave it, alone; other roles lose MCP', () => {
  const tools = require('../src/features/tools');
  const servers = require('../src/features/toolservers');
  const { mcpArgs } = require('../src/mcp');
  const cfg = { eco: 'eco', mcpServers: { memory: { command: 'npx', args: ['-y', 'm'], roles: ['worker'] } } };
  const run = role => { const ctx = { cfg, step: { role }, profile: { id: 'h', cli: 'claude' }, job: {} }; servers.hooks.route(ctx); tools.hooks.route(ctx); return ctx.profile; };
  const worker = run('worker'), reviewer = run('reviewer');
  assert.ok(worker.mcpStrict && !worker.disableMcp && worker.mcpServers.memory);
  assert.deepStrictEqual(mcpArgs(worker, 'claude').slice(0, 2), ['--strict-mcp-config', '--mcp-config']);
  assert.deepStrictEqual(mcpArgs(worker, 'codex').slice(0, 2), ['-c', 'mcp_servers={}'], 'codex: only these servers');
  assert.ok(reviewer.disableMcp);
});

test('update: streams the download with progress and draws a smooth bar', async () => {
  const { update, progressLine } = require('../src/cli/update');
  const dir = tmp(), exe = path.join(dir, 'dualcode'); fs.writeFileSync(exe, 'old');
  const body = Buffer.from('streamed binary'), sum = require('node:crypto').createHash('sha256').update(body).digest('hex');
  const chunks = [body.subarray(0, 5), body.subarray(5)];
  const fetch = async url => url.includes('releases/latest')
    ? { ok: true, json: async () => ({ tag_name: 'v9.0.0', assets: [{ name: 'dualcode-linux-x64', size: body.length, browser_download_url: '/bin' }, { name: 'SHA256SUMS', browser_download_url: '/sums' }] }) }
    : url === '/sums' ? { ok: true, text: async () => sum + '  dualcode-linux-x64\n' }
    : { ok: true, headers: { get: () => String(body.length) }, body: { getReader: () => ({ read: async () => chunks.length ? { done: false, value: new Uint8Array(chunks.shift()) } : { done: true } }) } };
  const seen = [];
  const r = await update({ current: '1.0.0', exe, platform: 'linux', arch: 'x64', fetch, progress: (g, t, end) => seen.push([g, t, !!end]) });
  assert.ok(r.updated);
  assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'streamed binary');
  assert.deepStrictEqual(seen, [[5, 15, false], [15, 15, false], [15, 15, true]]);
  const half = progressLine({ got: 50, total: 100, ms: 1000, width: 10 });
  assert.match(half, /█████░{5}\s+50%/);
  assert.match(half, /1 s left|1s left/);
  assert.match(progressLine({ got: 100, total: 100, ms: 1000, width: 10 }), /█{10}\s+100%/);
});

test('update check: asks GitHub at most every 6 hours and only reports a newer version', async () => {
  const { check } = require('../src/cli/update');
  let calls = 0; const data = {};
  const store = { get: k => data[k], update: async (k, v) => { data[k] = v; } };
  const fetch = async url => { if (!url.includes('api.github.com')) return { ok: false }; calls++; return { ok: true, json: async () => ({ tag_name: 'v2.0.0' }) }; };
  assert.strictEqual(await check({ current: '1.9.0', store, fetch, now: 1000 }), '2.0.0');
  assert.strictEqual(await check({ current: '1.9.0', store, fetch, now: 2000 }), '2.0.0');
  assert.strictEqual(calls, 1, 'cached');
  assert.strictEqual(await check({ current: '2.0.0', store, fetch, now: 3000 }), '');
  await check({ current: '1.9.0', store, fetch, now: 1000 + 7 * 3600e3 });
  assert.strictEqual(calls, 2, 'asks again after 6 hours');
});

test('update: takes the Cloudflare mirror in parts, checks the whole file, and falls back to GitHub when a part fails', async () => {
  const { update, MIRROR } = require('../src/cli/update');
  const zlib = require('node:zlib'), crypto = require('node:crypto');
  const dir = tmp(), exe = path.join(dir, 'dualcode'); fs.writeFileSync(exe, 'old');
  const gz = zlib.gzipSync(Buffer.from('mirrored binary')), sum = crypto.createHash('sha256').update(gz).digest('hex');
  const name = 'dualcode-linux-x64.gz', cut = 7;
  const served = { VERSION: '9.1.0\n', FILES: name + ' ' + gz.length + ' 2\n', SHA256SUMS: sum + '  ' + name + '\n', ['v9.1.0/' + name + '.part00']: gz.subarray(0, cut), ['v9.1.0/' + name + '.part01']: gz.subarray(cut) };
  const hits = [];
  const mk = (url, failPart) => {
    if (url.includes('api.github.com')) return { ok: true, json: async () => ({ tag_name: 'v9.1.0', assets: [{ name, size: gz.length, browser_download_url: '/gh' }, { name: 'SHA256SUMS', browser_download_url: MIRROR + '/SHA256SUMS' }] }) };
    if (url === '/gh') return { ok: true, arrayBuffer: async () => gz };
    const f = url.slice(MIRROR.length + 1); hits.push(f);
    if (failPart && f === 'v9.1.0/' + name + '.part01') return { ok: false, status: 500 };
    const v = served[f]; return v == null ? { ok: false, status: 404 } : { ok: true, text: async () => String(v), arrayBuffer: async () => v };
  };
  const xzOff = { ...process.env }; process.env.PATH = '';
  try {
    const r = await update({ current: '1.0.0', exe, platform: 'linux', arch: 'x64', fetch: async u => mk(u) });
    assert.ok(r.updated, r.message);
    assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'mirrored binary');
    assert.ok(hits.includes('v9.1.0/' + name + '.part00') && hits.includes('v9.1.0/' + name + '.part01'));
    fs.writeFileSync(exe, 'old'); const said = [];
    const r2 = await update({ current: '1.0.0', exe, platform: 'linux', arch: 'x64', fetch: async u => mk(u, true), say: m => said.push(m) });
    assert.ok(r2.updated);
    assert.ok(said.some(m => /trying GitHub/.test(m)));
    assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'mirrored binary');
  } finally { process.env.PATH = xzOff.PATH; }
});

test('main: -p prints only the answer; --output-format json prints one result object', async () => {
  const home = tmp(), cwd = tmp();
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ profiles: [{ id: 'w', cli: 'claude', model: 'haiku' }] }));
  const createEngine = deps => ({
    launch: async dir => {
      deps.emit('entry', { cwd: dir, entry: { kind: 'route', profile: 'w', phase: 'plan', text: 'w plans' } });
      deps.emit('entry', { cwd: dir, entry: { kind: 'result', text: 'Fixed the navbar.', cost: { tokens: { read: 100, cached: 900, written: 50 } } } });
      deps.emit('done', { cwd: dir });
    },
    view: () => ({ job: { finished: true, workflow: { phase: 'done', packages: [] } } }),
    isRunning: () => false, stop() {}, dispose() {}
  });
  const env = { DUALCODE_HOME: home, NO_COLOR: '1' };
  let out = sink();
  assert.strictEqual(await main(['-C', cwd, '-p', 'fix the navbar'], { stdout: out, stderr: sink(), stdin: noStdin, env, noSignals: true }, { createEngine }), 0);
  assert.strictEqual(out.text, 'Fixed the navbar.\n');
  out = sink();
  await main(['-C', cwd, '--team', '--output-format', 'json', 'fix the navbar'], { stdout: out, stderr: sink(), stdin: noStdin, env, noSignals: true }, { createEngine });
  const r = JSON.parse(out.text);
  assert.strictEqual(r.result, 'Fixed the navbar.');
  assert.strictEqual(r.is_error, false);
  assert.deepStrictEqual(r.usage, { input_tokens: 100, cached_tokens: 900, output_tokens: 50 });
  assert.deepStrictEqual(r.models, ['w']);
});

test('session: a new message while a task is open closes it and starts the new one; "task /race" runs /race', async () => {
  const home = tmp(), cwd = tmp(), out = sink(true);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ profiles: [{ id: 'w', cli: 'claude', model: 'haiku' }] }));
  const calls = []; let job = { goal: 'old task', finished: false, startedAt: 1, workflow: { phase: 'build', packages: [] } };
  const createEngine = deps => ({
    launch: async (dir, msg) => { calls.push('launch:' + msg.prompt); job = { goal: msg.prompt, finished: true, startedAt: 2, workflow: { phase: 'done', packages: [] } }; deps.emit('entry', { cwd: dir, entry: { kind: 'result', text: 'ok' } }); deps.emit('done', { cwd: dir }); },
    close: async () => { calls.push('close'); job = { ...job, finished: true }; },
    view: () => ({ job }), isRunning: () => false, stop() {}, dispose() {}
  });
  const inputs = [{ line: 'add feature cards' }];
  const readEntry = async () => inputs.shift() || { eof: true };
  await main(['--team'], { stdout: out, stderr: sink(), stdin: { isTTY: true }, env: { DUALCODE_HOME: home, NO_COLOR: '1' }, noSignals: true, readEntry }, { createEngine });
  assert.deepStrictEqual(calls, ['close', 'launch:add feature cards']);
  assert.match(out.text, /Closed “old task”/);
});

test('/usage: signed-out accounts can be removed right there; /accounts lists every subscription', async () => {
  const script = [];
  const { ctx, printed, saved } = menuCtx(script, [
    { id: 'c1', cli: 'claude', model: 'sonnet' }, { id: 'x1', cli: 'codex' }, { id: 'x2', cli: 'codex', configDir: '~/.codex-2' }, { id: 'x3', cli: 'codex', configDir: '~/.codex-3' }]);
  const view = ctx.engine.view;
  ctx.engine.view = () => { const v = view(); for (const p of ctx.cfg.profiles) if (p.configDir) v.accounts[p.account] = { connected: false, detail: 'Sign in required' }; return v; };
  const commands = require('../src/cli/commands');
  let title = '';
  script.push(opts => { title = opts.title; return choose(r => r.value === 'remove')(opts); });
  await commands.find('usage').run(ctx, '');
  assert.strictEqual(title, 'Codex 2 and Codex 3 are signed out');
  assert.deepStrictEqual(saved().profiles.map(p => p.id), ['c1', 'x1']);
  assert.match(printed.join('\n'), /Removed Codex 2 and Codex 3\./);
  let rows = [];
  script.push(opts => { rows = opts.rows; return null; });
  await commands.find('accounts').run(ctx, '');
  assert.deepStrictEqual(rows.map(r => r.group + ':' + r.label), ['Working:Claude Code', 'Working:Codex', 'More:Add an account or provider']);
});

test('intent: questions get a quick answer, requests to change code go to the team', () => {
  const { intent } = require('../src/cli/tui');
  const chat = ['in two short bullets, what does total in src/cart.js do? use `code`', 'can you explain how routing works?', 'how does the login flow work',
    'what is the difference between these two functions?', 'quick question, where is the config loaded?', 'why does this test fail sometimes?'];
  const task = ['the login page is broken, can you fix it?', 'could you add a test for the cart', 'fix the failing tests', 'add a dark mode toggle',
    'can u refactor src/cart.js', 'please rename total to subtotal'];
  for (const t of chat) assert.equal(intent(t), 'chat', t);
  for (const t of task) assert.equal(intent(t), 'task', t);
});
