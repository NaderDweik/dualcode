'use strict';

const { valid, allowed, selectServers } = require('../mcp');

function route(ctx) {
  const { cfg, profile, step } = ctx;
  if (!['claude', 'codex'].includes(profile.cli) || profile.disableMcp) return;
  if (!Object.keys(cfg.mcpServers || {}).length && !Array.isArray(cfg.mcpForRoles)) return;
  ctx.profile = { ...profile, mcpServers: selectServers(cfg, step) };
}

function view({ view, cfg }) {
  view.ext.tools = Object.entries(cfg.mcpServers || {}).map(([name, s]) => valid(name, s)
    ? { name, roles: s.roles.filter(role => allowed(cfg, [role])) }
    : { name, invalid: true });
}

module.exports = {
  hooks: { route, view },
  messages: { editServers: (_, { vscode }) => vscode.commands.executeCommand('workbench.action.openSettings', 'dualcode.mcpServers') }
};
