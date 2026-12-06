'use strict';
// Starts the dashboard, replacing an older one, without bash: used on Windows, where the
// session-start hook's `nohup node … &` from Git Bash is not reliable and bash cannot signal the
// Windows process. Also works elsewhere:  node lib/panel.js [start|stop|status]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch { return '0.0.0'; } })();
const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function env() {
  const { readEnv } = require('../dashboard/lib/config');
  return { ...readEnv(process.env.CONDUCTOR_CONFIG || path.join(os.homedir(), '.config', 'conductor', 'conductor.env')), ...process.env };
}
async function health(port) {
  try { const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) }); return r.ok ? await r.json() : null; } catch { return null; }
}
async function quit(port) {
  try { await fetch(`http://127.0.0.1:${port}/api/quit`, { method: 'POST', headers: { 'x-conductor': '1', 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(2000) }); } catch {}
  for (let i = 0; i < 40 && await health(port); i++) await sleep(250);
  const h = await health(port);
  if (h && h.pid) { try { process.kill(h.pid); } catch {} for (let i = 0; i < 20 && await health(port); i++) await sleep(250); } // a dashboard too old to know /api/quit
  return !(await health(port));
}

async function start() {
  const e = env();
  const port = Number(e.CONDUCTOR_PANEL_PORT) || 4747;
  const h = await health(port);
  if (h && !newer(VERSION, h.version || '0.0.0')) return `dashboard running at http://127.0.0.1:${port} (${h.version})`;
  if (h && !(await quit(port))) return `an older dashboard (${h.version}) is still running on port ${port} and did not stop`;
  const state = e.CONDUCTOR_HOME || path.join(os.homedir(), '.claude', 'conductor');
  fs.mkdirSync(state, { recursive: true });
  const log = fs.openSync(path.join(state, 'dashboard.log'), 'a');
  spawn(process.execPath, [path.join(ROOT, 'dashboard', 'server.js')], { detached: true, stdio: ['ignore', log, log], windowsHide: true, env: { ...process.env, CONDUCTOR_PANEL_PORT: String(port) } }).unref();
  for (let i = 0; i < 40; i++) { await sleep(250); const n = await health(port); if (n) return `dashboard ${h ? `updated ${h.version} → ${n.version}` : 'started'} at http://127.0.0.1:${port}`; }
  return `dashboard failed to start, see ${path.join(state, 'dashboard.log')}`;
}

if (require.main === module) {
  const cmd = process.argv[2] || 'start';
  const port = Number(env().CONDUCTOR_PANEL_PORT) || 4747;
  (cmd === 'start' ? start()
    : cmd === 'stop' ? quit(port).then(ok => (ok ? 'dashboard stopped' : 'dashboard did not stop'))
      : health(port).then(h => (h ? `dashboard ${h.version} running at http://127.0.0.1:${port}` : 'dashboard stopped')))
    .then(m => console.log(m)).catch(e => { console.error(String(e.message || e)); process.exitCode = 1; });
}
module.exports = { start, quit, health, newer };
