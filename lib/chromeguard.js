'use strict';
// PreToolUse hook for Claude Code's built-in browser tools (mcp__claude-in-chrome__*).
//
// The Claude in Chrome extension is signed in to one Claude account, and Claude Code's browser
// tools reach the browser of the account Claude Code itself is signed in with. When conductor
// switches accounts in the middle of a session (a usage limit, or the dashboard), those tools
// start reaching the other account's browser: the tabs the session opened, and their ids, are no
// longer there. This hook remembers which account a session's browser work started on. After a
// switch it turns the built-in call away and names the same tool on the account bridge
// (mcp__plugin_conductor_accounts__<account>_chrome__<tool>), which still drives the original
// browser through that account's sign-in. Off with CONDUCTOR_ACCOUNT_CONNECTORS=0 or
// CONDUCTOR_ACCOUNT_CHROME=0. Never blocks anything when unsure.
const fs = require('fs');
const os = require('os');
const path = require('path');

const PREFIX = 'mcp__claude-in-chrome__';
const BRIDGE = 'mcp__plugin_conductor_accounts__';
const KEEP_DAYS = 3;
const MAX_DENIES = 3;

function decide({ input, active, accounts, record, browsersOf, toolName }) {
  const tool = String(input.tool_name || '');
  if (!tool.startsWith(PREFIX) || !active) return { action: 'allow' };
  const short = tool.slice(PREFIX.length);
  if (!record || !accounts.includes(record.account)) return { action: 'allow', remember: active };
  if (record.account === active) return { action: 'allow', remember: active };
  // The browser the session used is gone (signed out, closed), or the model keeps coming back to
  // the built-in tools (the bridged ones failed): nothing to keep, follow the switch.
  if (browsersOf(record.account) === 0 || (record.denied || 0) >= MAX_DENIES) return { action: 'allow', remember: active };
  const old = record.account;
  const reason = `Conductor: Claude Code switched from Claude account "${old}" to "${active}" after this session started using Chrome. `
    + `The built-in claude-in-chrome tools now reach a different browser (the one signed in to "${active}"), without this session's tabs, sign-ins and pages. `
    + `Keep working in the "${old}" browser through the account bridge: call ${BRIDGE}${toolName(old, 'chrome', 'tabs_context_mcp')} with createIfEmpty: true first (tab ids do not carry over between the two), then ${BRIDGE}${toolName(old, 'chrome', short)} instead of this tool (load them with ToolSearch if they are deferred). `
    + `Only if the user wants to continue in "${active}"'s browser, use ${BRIDGE}${toolName(active, 'chrome', short)}.`;
  return { action: 'deny', reason, record: { ...record, denied: (record.denied || 0) + 1 } };
}

function main() {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { return; }
  const { readEnv } = require('../dashboard/lib/config');
  const env = { ...readEnv(process.env.CONDUCTOR_CONFIG || path.join(os.homedir(), '.config', 'conductor', 'conductor.env')), ...process.env };
  if (env.CONDUCTOR_ACCOUNT_CONNECTORS === '0' || env.CONDUCTOR_ACCOUNT_CHROME === '0' || env.CONDUCTOR_ROLE === 'worker') return;
  const stateDir = env.CONDUCTOR_HOME || path.join(os.homedir(), '.claude', 'conductor');
  let state = {};
  try { state = JSON.parse(fs.readFileSync(path.join(stateDir, 'accounts.json'), 'utf8')) || {}; } catch { return; }
  const accounts = (state.accounts || []).map(a => a.name);
  if (accounts.length < 2) return;
  const sid = String(input.session_id || '');
  if (!/^[\w-]{1,100}$/.test(sid)) return;
  const dir = path.join(stateDir, 'chrome-sessions');
  const file = path.join(dir, `${sid}.json`);
  let record = null;
  try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(path.join(stateDir, 'accounts-bridge-cache.json'), 'utf8')).chrome || {}; } catch {}
  // The bridge re-probes a connected browser every 30 minutes; trust its answer for an hour.
  const browsersOf = acc => { const c = cache[acc]; return c && typeof c.browsers === 'number' && Date.now() - c.checkedAt < 60 * 60e3 ? c.browsers : null; };
  const { toolName } = require('./connectors');
  const d = decide({ input, active: state.active, accounts, record, browsersOf, toolName });
  if (d.remember || d.record) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(d.record ? { ...d.record, t: Date.now() } : { account: d.remember, t: Date.now() }));
      // Forget sessions not seen for a few days.
      if (Math.random() < 0.05) for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); try { if (Date.now() - fs.statSync(p).mtimeMs > KEEP_DAYS * 864e5) fs.unlinkSync(p); } catch {} }
    } catch {}
  }
  if (d.action === 'deny') {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason } }) + '\n');
  }
}

if (require.main === module) { try { main(); } catch { /* never block Claude Code */ } }
module.exports = { decide };
