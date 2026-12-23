'use strict';
// `dualcode audit [--since YYYY-MM-DD] [--json]`: every task in this folder from the run log, for a reviewer or a
// compliance record: when, what was asked, which models planned, built and reviewed, what changed, the checks, the
// outcome and the tokens. Prompts are kept as typed; nothing leaves the machine.
function tasks(entries, since = 0) {
  const out = [];
  let cur = null;
  const close = () => { if (cur) out.push(cur); cur = null; };
  for (const e of entries) {
    if (e.kind === 'user' && !e.quick) { close(); cur = { at: e.t || 0, prompt: String(e.text || ''), models: {}, outcome: 'unfinished', files: [], notes: [] }; continue; }
    if (!cur) continue;
    if (e.kind === 'route' && e.profile) (cur.models[e.phase || e.role || 'step'] = cur.models[e.phase || e.role || 'step'] || new Set()).add(e.profile);
    else if (e.kind === 'warn' || e.kind === 'error') cur.notes.push((e.kind === 'error' ? 'error: ' : '') + String(e.text || '').slice(0, 300));
    else if (e.kind === 'result' || e.kind === 'blocked') {
      cur.outcome = e.kind === 'result' ? 'done' : 'blocked';
      cur.ended = e.t || 0;
      cur.summary = String(e.text || '').split('\n').filter(Boolean).slice(0, 3).join(' ').slice(0, 500);
      cur.files = (e.files || []).map(f => ({ path: f.path, status: f.status || 'modified', added: f.added || 0, removed: f.removed || 0 }));
      cur.tokens = e.cost?.tokens || e.tokens || undefined;
      cur.confidence = e.confidence?.level;
      if (e.secrets?.length) cur.notes.push('possible secrets flagged: ' + e.secrets.length);
      if (e.regression) cur.notes.push('regression: ' + e.regression.command);
      close();
    }
  }
  close();
  return out.filter(t => t.at >= since).map(t => ({ ...t, models: Object.fromEntries(Object.entries(t.models).map(([k, v]) => [k, [...v]])) }));
}

const day = t => (t ? new Date(t).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : '—');
function markdown(list, { folder = '', label = id => id } = {}) {
  const lines = ['# DualCode audit' + (folder ? ' · ' + folder : ''), '', 'Generated ' + day(Date.now()) + ' · ' + list.length + ' task' + (list.length === 1 ? '' : 's'), ''];
  for (const t of list) {
    lines.push('## ' + day(t.at) + ' · ' + t.outcome, '', '> ' + t.prompt.split('\n').slice(0, 6).join('\n> '), '');
    for (const [phase, ids] of Object.entries(t.models)) lines.push('- **' + phase + ':** ' + ids.map(label).join(', '));
    if (t.files.length) lines.push('- **files (' + t.files.length + '):** ' + t.files.slice(0, 40).map(f => '`' + f.path + '` +' + f.added + ' −' + f.removed).join(', '));
    if (t.confidence) lines.push('- **confidence:** ' + t.confidence);
    if (t.tokens) lines.push('- **tokens:** ' + t.tokens);
    for (const n of t.notes.slice(0, 6)) lines.push('- ' + n);
    if (t.summary) lines.push('', t.summary);
    lines.push('');
  }
  return lines.join('\n');
}
module.exports = { tasks, markdown };
