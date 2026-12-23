'use strict';
// Plugins: your own steps and rules on the same hook points the built-in features use (see src/hooks.js).
//   ~/.dualcode/plugins/*.js            yours: loaded for every run
//   <project>/.dualcode/plugins/*.js    the project's: loaded only when "projectPlugins": true is in your USER settings,
//                                       because a cloned repo should never run code just by being opened
// A plugin is a CommonJS module:  module.exports = { name: 'lint after build', hooks: { stepEnd: async ctx => { … } } }
// A broken plugin is skipped with a notice; a hook that throws is caught by the hook bus and never stops a run.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const POINTS = new Set(['request', 'route', 'plan', 'answer', 'event', 'forget', 'land', 'stepEnd', 'gate', 'goal', 'prompt', 'result', 'taskEnd', 'settled', 'usage', 'view']);
const homeDir = (env = process.env) => env.DUALCODE_HOME || path.join(os.homedir(), '.dualcode');

function dirs({ home = homeDir(), cwd, cfg = {} } = {}) {
  const list = [{ dir: path.join(home, 'plugins'), scope: 'user' }];
  if (cwd && cfg.projectPlugins === true) list.push({ dir: path.join(cwd, '.dualcode', 'plugins'), scope: 'project' });
  return list;
}

// → { plugins: [{ id, name, scope, file, hooks }], problems: [text] }
function load(opts = {}) {
  const plugins = [], problems = [];
  for (const { dir, scope } of dirs(opts)) {
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => /\.c?js$/.test(f)).sort(); } catch { continue; }
    for (const f of files.slice(0, 50)) {
      const file = path.join(dir, f);
      try {
        delete require.cache[require.resolve(file)];
        const m = require(file);
        const hooks = Object.fromEntries(Object.entries(m?.hooks || {}).filter(([k, fn]) => POINTS.has(k) && typeof fn === 'function'));
        const bad = Object.keys(m?.hooks || {}).filter(k => !POINTS.has(k));
        if (bad.length) problems.push('Plugin ' + f + ': unknown hook ' + bad.join(', ') + ' (skipped).');
        if (!Object.keys(hooks).length) { problems.push('Plugin ' + f + ' has no hooks.'); continue; }
        plugins.push({ id: scope + ':' + f.replace(/\.c?js$/, ''), name: String(m.name || f), scope, file, hooks });
      } catch (e) { problems.push('Plugin ' + f + ' did not load: ' + String(e.message || e).split('\n')[0].slice(0, 200)); }
    }
  }
  return { plugins, problems };
}

function wire(hooks, plugins) { for (const p of plugins) for (const [point, fn] of Object.entries(p.hooks)) hooks.on(point, fn); return plugins.length; }

const TEMPLATE = `'use strict';
// A DualCode plugin. Hook points and their ctx fields: see "Plugins" in the README.
module.exports = {
  name: 'lint after every build step',
  hooks: {
    // After a build step is accepted: run the linter and tell the log (ctx.log adds an entry).
    stepEnd: async ctx => {
      if (ctx.step.phase !== 'work') return;
      const r = require('node:child_process').spawnSync('npx', ['eslint', '--quiet', '.'], { cwd: ctx.cwd, encoding: 'utf8', timeout: 120000 });
      if (r.status) ctx.log?.({ kind: 'warn', text: 'eslint: ' + String(r.stdout || r.stderr).trim().split('\\n').slice(0, 3).join(' · ') });
    }
  }
};
`;
module.exports = { load, wire, dirs, POINTS, TEMPLATE };
