'use strict';
// Loads every feature module in this folder. A feature exports any of:
//   hooks:    { point: fn }               engine hook points (see src/hooks.js)
//   messages: { type: async (m, ctx) }    webview messages it owns
//   activate(ctx)                         once, after the engine exists (ctx: engine, post, pushState, root, vscode, context, settings)
const fs = require('fs'), path = require('path');
function loadFeatures(dir = __dirname) {
  return fs.readdirSync(dir).filter(f => f.endsWith('.js') && f !== 'index.js' && f !== 'list.js').sort().map(f => ({ id: f.slice(0, -3), ...require(path.join(dir, f)) }));
}
function wire(features, hooks) {
  for (const f of features) for (const [point, fn] of Object.entries(f.hooks || {})) hooks.on(point, fn);
  const handlers = {};
  for (const f of features) Object.assign(handlers, f.messages || {});
  return handlers;
}
module.exports = { loadFeatures, wire };
