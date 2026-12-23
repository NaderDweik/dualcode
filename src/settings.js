'use strict';
// The run settings, built from a getter for 'dualcode.*' keys. Shared by the editor (VS Code configuration) and the
// terminal command (editor settings.json files plus ~/.dualcode/settings.json), so both build the same team.
const { profiles, roleChains, roleEfforts, validRule } = require('./profiles');
const { cleanCustomRoles } = require('./roles');
const { cleanPlaybook } = require('./playbook');

function buildSettings(get, { trusted = true } = {}) {
  const c = { get };
  const problems = [];
  const allowed = (c.get('claudeAllowedTools') || []).filter(t => typeof t === 'string' && validRule(t));
  const customRoles = cleanCustomRoles(c.get('customRoles'), problems);
  // Full access: every builder runs without permission checks (each CLI's own skip-permissions switch).
  const fullAccess = c.get('fullAccess') === true;
  const list = profiles(c.get('profiles'), problems).map(p => (p.cli === 'claude' && !p.allowedTools.length ? { ...p, allowedTools: allowed } : p)).map(p => (fullAccess ? { ...p, fullAccess: true } : p));
  return {
    profiles: list, problems, fullAccess,
    mcpServers: c.get('mcpServers'), mcpForRoles: c.get('mcpForRoles'),
    customRoles, playbook: cleanPlaybook(c.get('playbook'), problems),
    chains: roleChains(list, c.get('roles') || {}, customRoles),
    efforts: roleEfforts(c.get('roles') || {}, customRoles),
    eco: c.get('eco') || 'balanced',
    guard: c.get('guard') !== false,
    reviewBeforeApply: !!c.get('reviewBeforeApply'),
    chatRole: c.get('chatRole') || 'supervisor',
    reserveAbove: c.get('reserveLeadCapacityAbove') ?? 80,
    strictRoles: !!c.get('strictRoles'),
    maxParallel: Math.max(1, Math.min(4, c.get('maxParallel') ?? 3)),
    isolateParallel: c.get('isolateParallel') !== false,
    approvePlan: !!c.get('approvePlan'),
    autoResume: c.get('autoResume') !== false,
    answerStyle: ['concise', 'explanatory', 'learning'].includes(c.get('answerStyle')) ? c.get('answerStyle') : 'normal',
    reuseSessions: c.get('reuseSessions') !== false,
    addDirs: (Array.isArray(c.get('addDirs')) ? c.get('addDirs') : []).filter(d => typeof d === 'string' && d.trim() && !/[\0\n]/.test(d)).slice(0, 10),
    shellHooks: require('./features/shellhooks').clean(c.get('hooks')),
    notify: ['off', 'always'].includes(c.get('notify')) ? c.get('notify') : 'auto',
    eco: c.get('eco') || 'balanced',
    runChecks: trusted && c.get('runChecks') !== false,
    mcpForRoles: c.get('mcpForRoles'),
    rolloverTokens: c.get('rolloverTokens') || 0,
    eco: ['max', 'balanced', 'eco'].includes(c.get('eco')) ? c.get('eco') : 'balanced',
    extraRules: c.get('rules') || '',
    useProjectRules: c.get('useProjectRules') !== false,
    progressFile: c.get('progressFile') ?? '.dualcode/PROGRESS.md',
    idleMs: (c.get('idleTimeoutMinutes') ?? 20) * 60000,
    packetBudget: 9000,
    handoffBudget: 6000,
    limitCooldownMs: 15 * 60000,
    maxAttempts: 3,
    usageRefreshMs: (c.get('usageRefreshMinutes') ?? 1) * 60000,
    // 1.3 cost and trust switches (all on by default) and their values.
    fastPath: c.get('fastPath') !== false,
    leanAsk: c.get('leanAsk') !== false,
    taskBudget: c.get('taskBudget') || '',
    loopBreak: c.get('loopBreak') !== false,
    trustChecks: c.get('trustChecks') !== false,
    proveTests: trusted && c.get('proveTests') !== false,
    regressionWatch: trusted && c.get('regressionWatch') !== false,
    crossReview: c.get('crossReview') !== false,
    trackRecord: c.get('trackRecord') !== false,
    pacing: c.get('pacing') !== false,
    testImpact: c.get('testImpact') !== false,
    learnFromReviews: c.get('learnFromReviews') !== false,
    localFirst: c.get('localFirst') === true,
    monorepo: c.get('monorepo') !== false,
    warmCli: c.get('warmCli') !== false,
    stopOn: (Array.isArray(c.get('stopOn')) ? c.get('stopOn') : []).filter(x => typeof x === 'string' && x.trim()).slice(0, 40),
    prices: c.get('prices') && typeof c.get('prices') === 'object' ? c.get('prices') : {}
  };
}

module.exports = { buildSettings };
