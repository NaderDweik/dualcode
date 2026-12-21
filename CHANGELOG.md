# Changelog

## 0.4.1

- Publisher set to naderdweik and Nader Dweik credited as author for Open VSX.

## 0.4.0

- Any number of models: profiles for Claude Code, Codex, Gemini CLI and custom stdio CLIs, grouped into subscriptions. A second subscription of the same CLI uses its own `configDir`.
- Role-based routing (lead, supervisor, worker, reviewer) with ordered role lists, headroom balancing, lead-capacity reserve, per-model windows, parallel spreading and chat stickiness. Every routing decision is explained in the log.
- Built-in playbook for every model: quality bar, evidence, root causes, reuse, token rules, autonomy and boundaries, plus a taste test for visual work and an escalation ladder (same tier, one tier up, lead, then blocked). User rules in settings and `.dualcode/RULES.md`.
- Plan usage fixed: account-wide windows read from each CLI and updated live from Claude Code's rate-limit events, stored per account instead of per workspace, with reset countdowns and staleness. Workspace activity (turns, tokens, cache reuse) is shown separately.
- Continuity: checkpoints around every step, limit failover with partial-edit recovery, cooldowns until the reported reset, automatic resume at the earliest reset, stall detection, chat session rollover with compact handoffs, and a readable `.dualcode/PROGRESS.md`.
- New panel: Session, Usage and Team tabs built on the editor's theme, capacity strip, task card with phase track and packages, compact log with expandable commands, and a final report with what to look at first and what was left for you.
- Fixed: a blocked workflow can be resumed once you address the blocker (0.3 treated it as finished). A step whose answer is not valid JSON is asked once more instead of failing the run.
- 26 offline tests and an activation smoke test against a fake VS Code API.

## 0.3.0

- Claude Code and Codex in one sidebar with Auto fallback after a usage limit.
