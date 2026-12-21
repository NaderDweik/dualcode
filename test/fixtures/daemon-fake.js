'use strict';
// Child process for the background tests: runs src/daemon.js with a fake engine. argv: folder.
const { main } = require('../../src/daemon');
const cwd = process.argv[2];
const createEngine = deps => {
  let release;
  const stopped = new Promise(r => { release = r; });
  return {
    async launch(folder, message) {
      deps.emit('entry', { cwd: folder, entry: { t: 1, kind: 'user', text: message.prompt } });
      await deps.store.update('job:v2:' + folder, { goal: message.prompt, finished: false });
      if (message.prompt === 'hang') { await stopped; await deps.store.update('job:v2:' + folder, { goal: message.prompt, finished: false, checkpoint: true }); return; }
      deps.emit('entry', { cwd: folder, entry: { t: 2, id: 'c1', kind: 'command', text: 'npm test', status: 'running' } });
      deps.emit('entry-update', { cwd: folder, id: 'c1', patch: { status: 'done' } });
      await deps.store.update('job:v2:' + folder, { goal: message.prompt, finished: true });
    },
    stop: () => release(),
    dispose() {}
  };
};
main(cwd, { createEngine, config: () => ({}), beatMs: 100 }).then(c => process.exit(c));
