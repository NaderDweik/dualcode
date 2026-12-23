'use strict';
// A team policy committed with the project: .dualcode/policy.json. It can only make DualCode stricter, never looser,
// so it is safe to read from any folder. Keys:
//   stopOn        ["migrations/", "*.lock"]   pause before these paths are edited (added to your own list)
//   taskBudget    "400k"                      the most tokens one task may use (the lower of yours and this)
//   allowCli      ["claude", "codex"]         only these coding CLIs may run here
//   requireChecks true                        trust checks, test proofs and cross-vendor reviews stay on
//   approvePlan   true                        every plan waits for approval
const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join('.dualcode', 'policy.json');
const tokens = v => { const m = String(v || '').trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([km]?)$/); return m ? Math.round(Number(m[1]) * (m[2] === 'm' ? 1e6 : m[2] === 'k' ? 1e3 : 1)) : 0; };

function read(cwd, problems = []) {
  if (!cwd) return null;
  let text; try { text = fs.readFileSync(path.join(cwd, FILE), 'utf8'); } catch { return null; }
  let p; try { p = JSON.parse(text); } catch (e) { problems.push('Could not read ' + FILE + ': ' + e.message); return null; }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  return {
    stopOn: Array.isArray(p.stopOn) ? p.stopOn.filter(x => typeof x === 'string' && x.trim()).slice(0, 40) : [],
    taskBudget: tokens(p.taskBudget),
    allowCli: Array.isArray(p.allowCli) ? p.allowCli.filter(x => typeof x === 'string').map(x => x.toLowerCase()) : null,
    requireChecks: p.requireChecks === true,
    approvePlan: p.approvePlan === true
  };
}

// settings (from buildSettings) + policy → the same settings, tightened. Adds settings.policy for display.
function apply(s, pol) {
  if (!pol) return s;
  s.policy = pol;
  s.stopOn = [...new Set([...(s.stopOn || []), ...pol.stopOn])].slice(0, 80);
  if (pol.taskBudget) { const own = tokens(s.taskBudget); s.taskBudget = String(own ? Math.min(own, pol.taskBudget) : pol.taskBudget); }
  if (pol.allowCli) {
    const off = [];
    s.profiles = s.profiles.map(p => (pol.allowCli.includes(p.cli) || !p.enabled ? p : (off.push(p.label || p.id), { ...p, enabled: false })));
    if (off.length) s.problems.push('This project\'s policy allows only ' + pol.allowCli.join(', ') + '; turned off here: ' + off.join(', ') + '.');
  }
  if (pol.requireChecks) Object.assign(s, { trustChecks: true, proveTests: true, regressionWatch: true, crossReview: true });
  if (pol.approvePlan) s.approvePlan = true;
  return s;
}
module.exports = { read, apply, FILE, tokens };
