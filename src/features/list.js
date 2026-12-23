'use strict';
// Every feature module, listed by name so a bundler (the terminal binary) can see them. loadFeatures() in index.js
// reads the folder instead; test/cli.test.js checks the two agree.
module.exports = {
  'background': require('./background.js'),
  'bestof': require('./bestof.js'),
  'checks': require('./checks.js'),
  'context': require('./context.js'),
  'delight': require('./delight.js'),
  'dropfiles': require('./dropfiles.js'),
  'eco': require('./eco.js'),
  'fast': require('./fast.js'),
  'estimate': require('./estimate.js'),
  'guard': require('./guard.js'),
  'integrations': require('./integrations.js'),
  'memory': require('./memory.js'),
  'mentions': require('./mentions.js'),
  'overhead': require('./overhead.js'),
  'plan': require('./plan.js'),
  'presets': require('./presets.js'),
  'queue': require('./queue.js'),
  'recipes': require('./recipes.js'),
  'review': require('./review.js'),
  'steer': require('./steer.js'),
  'timeline': require('./timeline.js'),
  'tokens': require('./tokens.js'),
  'toolservers': require('./toolservers.js'),
  'tools': require('./tools.js'),
};
