'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { catalog, parseCodex, codexDefault, _reset } = require('../src/models');
const { mergeProfiles } = require('../src/teamedit');
const { profiles, roleChains } = require('../src/profiles');
const { rank } = require('../src/router');
const { ADAPTERS } = require('../src/adapters');

const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures', 'codex-models.json'), 'utf8');
const home = body => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-cfg-')); if (body !== undefined) fs.writeFileSync(path.join(d, 'config.toml'), body); return d; };
const memento = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? m.get(k) : d), update: (k, v) => m.set(k, v) }; };

test('parseCodex keeps listed models, sorted by priority', () => {
  const m = parseCodex(FIXTURE);
  assert.deepEqual(m.map(x => x.id), ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna']); // gpt-reserve is hidden
  assert.equal(m[0].label, 'GPT-6.3-Astra');
  assert.ok(m[0].efforts.includes('xhigh') && m[0].note);
  assert.equal(m[0].defaultEffort, 'low');
});
test('parseCodex rejects other shapes', () => {
  assert.throws(() => parseCodex('not json'));
  assert.throws(() => parseCodex('{"x":1}'));
});
test('codexDefault reads only the top-level model keys', () => {
  const d = home('# c\nmodel = "gpt-6.2-astra"\nmodel_reasoning_effort = \'medium\'\n[profiles.x]\nmodel = "nope"\n');
  assert.deepEqual(codexDefault(d), { model: 'gpt-6.2-astra', effort: 'medium' });
  assert.equal(codexDefault(home('[a]\nmodel = "x"\n')), null);
  assert.equal(codexDefault(path.join(d, 'missing')), null);
});
test('codexDefault honours CODEX_HOME', () => {
  assert.equal(codexDefault('', { CODEX_HOME: home('model = "m1"\n') }).model, 'm1');
});
test('catalog: codex runs `codex debug models` with a 15 s timeout and caches', async () => {
  _reset();
  const calls = [];
  const run = async (bin, args, o) => { calls.push({ bin, args, o }); return FIXTURE; };
  const d = home('model = "gpt-6.2-astra"\nmodel_reasoning_effort = "medium"\n');
  const c = await catalog('codex', { run, configDir: d, store: memento() });
  assert.deepEqual(calls[0].args, ['debug', 'models']);
  assert.equal(calls[0].o.timeout, 15000);
  assert.equal(c.models.length, 4);
  assert.deepEqual(c.fallback, { model: 'gpt-6.2-astra', effort: 'medium' });
  await catalog('codex', { run, configDir: d });
  assert.equal(calls.length, 1, 'second call served from the process cache');
});
test('catalog: a fresh globalState copy answers at once and refreshes in the background', async () => {
  _reset();
  const store = memento();
  store.update('dualcode.models.codex', { at: Date.now() - 3600e3, models: [{ id: 'old', label: 'Old', note: '', efforts: ['low'], defaultEffort: '' }] });
  let updated = null;
  const c = await catalog('codex', { run: async () => FIXTURE, store, onUpdate: cli => { updated = cli; } });
  assert.equal(c.models[0].id, 'old');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(updated, 'codex');
  assert.equal((await catalog('codex', { run: async () => { throw new Error('no'); } })).models[0].id, 'gpt-6.3-astra');
});
test('catalog: a stale copy is not trusted', async () => {
  _reset();
  const store = memento();
  store.update('dualcode.models.codex', { at: Date.now() - 25 * 3600e3, models: [{ id: 'old', label: 'Old', note: '', efforts: [], defaultEffort: '' }] });
  assert.equal((await catalog('codex', { run: async () => FIXTURE, store })).models[0].id, 'gpt-6.3-astra');
});
test('catalog: failures, bad output and unknown CLIs give null', async () => {
  _reset();
  assert.equal(await catalog('codex', { run: async () => { throw new Error('boom'); } }), null);
  assert.equal(await catalog('codex', { run: async () => '{"models":"x"}' }), null);
  assert.equal(await catalog('codex', {}), null);
  assert.equal(await catalog('gemini', { run: async () => FIXTURE }), null);
});
test('catalog: claude lists the documented aliases and no fallback', async () => {
  const c = await catalog('claude', {});
  assert.deepEqual(c.models.map(m => m.id), ['fable', 'opus', 'sonnet', 'haiku']);
  assert.deepEqual(c.models[0].efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(c.fallback, null);
});
test('effort is persisted, validated and cleared', () => {
  const raw = [{ id: 'codex', cli: 'codex', model: '' }];
  assert.equal(mergeProfiles(raw, [{ id: 'codex', model: 'gpt-6.3-astra', effort: 'xhigh' }])[0].effort, 'xhigh');
  assert.equal('effort' in mergeProfiles([{ id: 'codex', cli: 'codex', effort: 'high' }], [{ id: 'codex', effort: '' }])[0], false);
  assert.equal('effort' in mergeProfiles(raw, [{ id: 'codex', effort: 'high; rm -rf' }])[0], false);
  assert.equal(profiles([{ id: 'c', cli: 'codex', effort: 'High' }])[0].effort, 'high');
  assert.equal(profiles([{ id: 'c', cli: 'codex', effort: 'a b' }])[0].effort, '');
});
test('adapters pass model and effort once', () => {
  const codexArgs = ADAPTERS.codex.args({ model: 'gpt-6.3-astra', effort: 'high' }, {});
  assert.equal(codexArgs.filter(a => a === '-m').length, 1);
  assert.ok(codexArgs.includes('model_reasoning_effort=high'));
  const claudeArgs = ADAPTERS.claude.args({ model: 'fable', effort: 'max' }, {});
  assert.deepEqual(claudeArgs.slice(claudeArgs.indexOf('--model'), claudeArgs.indexOf('--model') + 4), ['--model', 'fable', '--effort', 'max']);
});
test('a Codex profile with the lead role is accepted and routed', () => {
  const list = profiles([{ id: 'codex', cli: 'codex', model: 'gpt-6.3-astra', effort: 'high', roles: ['lead', 'worker'] }, { id: 'opus', cli: 'claude', model: 'opus', roles: ['supervisor'] }]);
  const chains = roleChains(list, {});
  assert.deepEqual(chains.lead, ['codex']);
  const { ranked } = rank(list, { role: 'lead', chains, snapshots: {} });
  assert.equal(ranked[0].profile.id, 'codex');
  assert.match(ranked[0].reason, /first choice for lead/);
});

test('agy models: effort suffixes fold into one model each', () => {
  const { parseAgy } = require('../src/models');
  const text = 'Fetching available models...\ngemini-helium-high\tGemini Helium (High)\ngemini-helium-xhigh\tGemini Helium (XHigh)\ngemini-helium-medium\tGemini Helium (Medium)\ngemini-helium-low\tGemini Helium (Low)\ngemini-4-hydrogen-high\tGemini Hydrogen (High)\ngemini-4-hydrogen-low\tGemini Hydrogen (Low)\n';
  assert.deepEqual(parseAgy(text), [
    { id: 'gemini-helium', label: 'Gemini Helium', note: '', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
    { id: 'gemini-4-hydrogen', label: 'Gemini Hydrogen', note: '', efforts: ['low', 'high'], defaultEffort: '' }]);
});
