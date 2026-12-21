const test = require('node:test');
const assert = require('node:assert');
const { loadFeatures } = require('../src/features');

// Background runs and tests have no VS Code context: every feature must activate without one.
test('every feature activates without a VS Code context', () => {
  const engine = { job: () => null, hooks: { on() {} }, store: { get: (k, d) => d, update: async () => {} } };
  for (const f of loadFeatures()) assert.doesNotThrow(() => f.activate?.({ engine, post() {}, pushState() {}, root: () => '', settings: () => ({}) }), f.name || 'feature');
});
