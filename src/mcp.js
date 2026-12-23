'use strict';

const object = v => v && typeof v === 'object' && !Array.isArray(v);
const strings = a => Array.isArray(a) && a.every(s => typeof s === 'string' && !s.includes('\0'));
function valid(name, s) {
  if (!/^[\w-]+$/.test(name) || Object.hasOwn(Object.prototype, name) || !object(s)) return false;
  const cmd = s.command;
  if (typeof cmd !== 'string' || !cmd.trim() || cmd !== cmd.trim() || /^-|[\x00-\x1f;&|<>$\x60"'*?]/.test(cmd)) return false;
  if (/\s/.test(cmd) && !/^(?:\/|[A-Za-z]:[\\/])/.test(cmd)) return false;
  if (!strings(s.roles) || s.args !== undefined && !strings(s.args)) return false;
  return s.env === undefined || object(s.env) && Object.entries(s.env).every(([k, v]) => /^[A-Za-z_]\w*$/.test(k) && strings([v]));
}

function allowed(cfg, roles) {
  return !Array.isArray(cfg.mcpForRoles) || roles.some(r => cfg.mcpForRoles.includes(r));
}

function selectServers(cfg, step) {
  const roles = step.custom ? [step.custom, 'custom:' + step.custom, cfg.customRoles?.find(r => r.id === step.custom)?.name].filter(Boolean) : [step.role];
  if (!allowed(cfg, roles)) return {};
  const list = [];
  for (const [name, s] of Object.entries(cfg.mcpServers || {})) {
    if (!valid(name, s) || !roles.some(r => s.roles.includes(r))) continue;
    list.push([name, { command: s.command, args: s.args || [], env: s.env || {} }]);
  }
  return Object.fromEntries(list);
}

function mcpArgs(p, cli) {
  // The lean-tools adapter switch owns the empty configuration when it has been set.
  if (!p.mcpServers || p.disableMcp) return [];
  const entries = Object.entries(p.mcpServers);
  // mcpStrict: only these servers, not the ones from the CLI's own setup.
  if (cli === 'claude') return [...(entries.length && !p.mcpStrict ? [] : ['--strict-mcp-config']), '--mcp-config', JSON.stringify({ mcpServers: p.mcpServers })];
  if (!entries.length) return ['-c', 'mcp_servers={}'];
  const args = p.mcpStrict ? ['-c', 'mcp_servers={}'] : [];
  for (const [name, s] of entries) {
    const set = (key, value) => args.push('-c', 'mcp_servers.' + name + '.' + key + '=' + JSON.stringify(value));
    set('command', s.command);
    set('args', s.args);
    for (const [key, value] of Object.entries(s.env)) set('env.' + key, value);
  }
  return args;
}

// A failed CLI may echo the supplied config in stderr or in a JSON event.
function redactor(servers) {
  const values = Object.values(servers || {}).flatMap(s => Object.values(s.env || {})).filter(Boolean);
  const secrets = [...new Set(values.flatMap(v => [v, JSON.stringify(v).slice(1, -1)]))].sort((a, b) => b.length - a.length);
  return text => {
    if (typeof text === 'string') for (const v of secrets) text = text.replaceAll(v, '[redacted]');
    return text;
  };
}

module.exports = { valid, allowed, selectServers, mcpArgs, redactor };
