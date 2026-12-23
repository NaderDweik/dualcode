'use strict';

const GUIDE = 'Long command output: redirect it to .dualcode/out/<name>.log and read only what you need with grep -n / tail.';

function route(ctx) {
  const { step, cfg, profile, job } = ctx;
  if (!['claude', 'codex'].includes(profile.cli)) return;
  const eco = cfg.eco === 'eco', max = cfg.eco === 'max';
  const keep = Array.isArray(cfg.mcpForRoles) ? cfg.mcpForRoles : max ? null : eco ? ['lead'] : ['lead', 'worker', 'supervisor'];
  const role = step.custom || step.role;
  const name = step.custom && job?.workflow?.roles?.[step.check ? 'check' : 'build']?.find(r => r.id === role)?.name;
  const p = ctx.profile = { ...profile };
  // Roles that keep no MCP drop the servers inherited from the CLI's own setup. Servers given to this role in
  // dualcode.mcpServers (/mcp) stay, alone, unless dualcode.mcpForRoles says otherwise.
  if (keep && !keep.includes(role) && !(name && keep.includes(name))) {
    const mine = Array.isArray(cfg.mcpForRoles) ? {} : require('../mcp').selectServers(cfg, step);
    if (Object.keys(mine).length) { p.mcpServers = mine; p.mcpStrict = true; } else p.disableMcp = true;
  }
  if (max) return;
  if (p.cli === 'claude') p.env = { ...p.env, BASH_MAX_OUTPUT_LENGTH: eco ? '12000' : '30000' };
  else p.toolOutputLimit = eco ? 3000 : 8000;
}

function prompt(ctx) {
  if (ctx.cfg.eco !== 'max' && ['work', 'review'].includes(ctx.step.phase)) ctx.text += '\n\n' + GUIDE;
}

module.exports = { hooks: { route, prompt } };
