'use strict';
// MCP server "devices": lets the model work on the user's other paired computers (Devices page):
// look at their system and Conductor setup, list folders, read and write files, run commands and
// hand a task to Claude Code there. Requests go through this computer's dashboard, which holds the
// pairing keys (lib/sync.js); what each computer allows is set on that computer (lib/remotehost.js).
const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch { return '0'; } })();
const PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18'];
const MAX_TEXT = 60000;

const INSTRUCTIONS = `Conductor devices: the user's other computers, paired on the dashboard's Devices page and on the same network. Use these tools when the user asks about or wants something done on "the other computer", "the Windows PC", "the Mac" etc., instead of asking them to copy commands and output back and forth. Call devices first to see names, platforms and what each allows (off / read / full; the user sets it on that computer). Commands run in that computer's shell: PowerShell on Windows, the login shell elsewhere. Long commands and Claude Code tasks keep running there: you get a job id, poll it with device_job. Files with credentials are never readable.`;

const dev = { type: 'string', description: 'Paired computer name, from the devices tool' };
const TOOLS = [
  { name: 'devices', description: 'List the user\'s paired computers: name, platform, whether it is on the network now, and what it allows this computer to do (off, read, full).', inputSchema: { type: 'object', properties: {} } },
  { name: 'device_info', description: 'System and Conductor details of a paired computer: OS, user, home, shell, Node, Claude Code, git and Conductor versions, its dashboard, each worker CLI and where it was found (or not), its projects with git state, PATH.', inputSchema: { type: 'object', properties: { device: dev }, required: ['device'] } },
  { name: 'device_ls', description: 'List a folder on a paired computer (absolute path, or starting with ~ for its home).', inputSchema: { type: 'object', properties: { device: dev, path: { type: 'string' } }, required: ['device', 'path'] } },
  { name: 'device_read', description: 'Read a text file on a paired computer (absolute path or ~/...). Up to 1 MB per call; use offset for more.', inputSchema: { type: 'object', properties: { device: dev, path: { type: 'string' }, offset: { type: 'number' }, max_bytes: { type: 'number' } }, required: ['device', 'path'] } },
  { name: 'device_write', description: 'Write (create or replace) a text file on a paired computer. Needs "full" there.', inputSchema: { type: 'object', properties: { device: dev, path: { type: 'string' }, content: { type: 'string' } }, required: ['device', 'path', 'content'] } },
  { name: 'device_run', description: 'Run a shell command on a paired computer (PowerShell on Windows, the login shell on macOS/Linux) in cwd (default: its home). Waits up to wait_sec (default 60) and returns the output; if it is still running, returns a job id for device_job. Needs "full" there.', inputSchema: { type: 'object', properties: { device: dev, command: { type: 'string' }, cwd: { type: 'string' }, wait_sec: { type: 'number' }, timeout_sec: { type: 'number', description: 'stop it after this long (default 600)' } }, required: ['device', 'command'] } },
  { name: 'device_claude', description: 'Give Claude Code on a paired computer a task, run headless (claude -p, permissions bypassed) in cwd, usually a project folder there. Its session is saved in that project. Returns a job id at once or after wait_sec; poll with device_job. Needs "full" there.', inputSchema: { type: 'object', properties: { device: dev, prompt: { type: 'string' }, cwd: { type: 'string' }, model: { type: 'string' }, wait_sec: { type: 'number' }, timeout_sec: { type: 'number', description: 'default 3600' } }, required: ['device', 'prompt', 'cwd'] } },
  { name: 'device_job', description: 'Output and state of a command or Claude task started on a paired computer. Pass from = the previous result\'s next to get only new output. Waits up to wait_sec (default 30) for it to finish.', inputSchema: { type: 'object', properties: { device: dev, job: { type: 'string' }, from: { type: 'number' }, wait_sec: { type: 'number' } }, required: ['device', 'job'] } },
  { name: 'device_stop', description: 'Stop a running command or Claude task on a paired computer.', inputSchema: { type: 'object', properties: { device: dev, job: { type: 'string' } }, required: ['device', 'job'] } },
];

function loadEnv() {
  const { readEnv } = require('../dashboard/lib/config');
  return { ...readEnv(process.env.CONDUCTOR_CONFIG || path.join(os.homedir(), '.config', 'conductor', 'conductor.env')), ...process.env };
}

function createClient({ port, fetchImpl = fetch }) {
  // Calls that only read (or ask about a job) are tried again while the dashboard restarts, e.g. to
  // a newer version: the job lives on the other computer and is still there. Calls that start
  // something are never repeated, so a command cannot run twice.
  const SAFE = /^r_(info|ls|read|job)$/;
  const post = async (p, body, retryMs = 0) => {
    let r;
    const until = Date.now() + retryMs;
    for (;;) {
      try {
        r = await fetchImpl(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conductor': '1' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(60000) });
        break;
      } catch (e) {
        if (Date.now() < until) { await new Promise(res => setTimeout(res, 2000)); continue; }
        throw new Error(retryMs ? `lost the Conductor dashboard on this computer (port ${port}) and it did not come back; the job may still be running there: ask with device_job` : `the Conductor dashboard is not running on this computer (port ${port}); it starts with every Claude Code session, or run conductor-panel start`);
      }
    }
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  };
  const remote = (device, op, args) => post('/api/remote', { device, op, args }, SAFE.test(op) ? 90000 : 0);
  const tail = s => (s.length > MAX_TEXT ? `[… ${s.length - MAX_TEXT} earlier characters cut; use from to page]\n${s.slice(-MAX_TEXT)}` : s);
  const jobText = j => `${j.done ? `finished, exit code ${j.rc}` : `still running (job ${j.job})`} after ${j.secs}s · next=${j.next}${j.dropped ? ' · older output was dropped' : ''}\n\n${tail(j.output || '')}`;

  // Wait for a job in slices the channel allows (the other side waits at most 15 s per call).
  async function follow(device, j, waitSec) {
    let out = j.output || '';
    const until = Date.now() + Math.max(0, Math.min(600, waitSec)) * 1000;
    while (!j.done && Date.now() < until) {
      j = await remote(device, 'r_job', { job: j.job, from: j.next, wait: Math.min(15, Math.ceil((until - Date.now()) / 1000)) });
      out += j.output || '';
    }
    return { ...j, output: out };
  }

  async function call(name, a = {}) {
    switch (name) {
      case 'devices': {
        const d = await post('/api/remote/devices', {});
        if (!d.on) return 'Sync is off on this computer, so no other computer is reachable: turn it on in the dashboard → Devices.';
        if (!d.devices.length) return 'No paired computers yet: pair one on the dashboard\'s Devices page.';
        return d.devices.map(x => `${x.name} — ${x.platform || '?'}, ${x.online ? 'on the network' : 'not seen on the network'}, allows: ${x.allows}${x.waiting ? ' (pairing not accepted there yet)' : ''}`).join('\n');
      }
      case 'device_info': return JSON.stringify((await remote(a.device, 'r_info', {})).info, null, 1);
      case 'device_ls': {
        const r = await remote(a.device, 'r_ls', { path: a.path });
        return `${r.path}\n` + r.entries.map(e => `${e.type === 'dir' ? 'd' : e.type === 'link' ? 'l' : '-'} ${String(e.size ?? '').padStart(10)}  ${e.mtime ? new Date(e.mtime).toISOString().slice(0, 16).replace('T', ' ') : ''.padEnd(16)}  ${e.name}`).join('\n') + (r.truncated ? '\n[… more entries]' : '');
      }
      case 'device_read': {
        const r = await remote(a.device, 'r_read', { path: a.path, offset: a.offset, max: a.max_bytes });
        const more = r.offset + r.n < r.size ? `\n[… ${r.size - r.offset - r.n} more bytes: offset=${r.offset + r.n}]` : '';
        return `${r.path} (${r.size} bytes${r.offset ? `, from ${r.offset}` : ''})\n\n${r.text || ''}${more}`;
      }
      case 'device_write': { const r = await remote(a.device, 'r_write', { path: a.path, content: a.content }); return `wrote ${r.bytes} bytes to ${r.path}`; }
      case 'device_run': {
        const j = await remote(a.device, 'r_exec', { command: a.command, cwd: a.cwd, timeout: a.timeout_sec, wait: Math.min(15, a.wait_sec ?? 60) });
        return jobText(await follow(a.device, j, (a.wait_sec ?? 60) - 15));
      }
      case 'device_claude': {
        const j = await remote(a.device, 'r_claude', { prompt: a.prompt, cwd: a.cwd, model: a.model, timeout: a.timeout_sec, wait: Math.min(15, a.wait_sec ?? 0) });
        return jobText(await follow(a.device, j, (a.wait_sec ?? 0) - 15));
      }
      case 'device_job': {
        const j = await remote(a.device, 'r_job', { job: a.job, from: a.from, wait: Math.min(15, a.wait_sec ?? 30) });
        return jobText(await follow(a.device, j, (a.wait_sec ?? 30) - 15));
      }
      case 'device_stop': await remote(a.device, 'r_stop', { job: a.job }); return `stopped ${a.job}`;
    }
    throw new Error(`unknown tool ${name}`);
  }
  return { call };
}

function serve({ client, tools, input = process.stdin, output = process.stdout }) {
  const write = m => output.write(JSON.stringify(m) + '\n');
  async function handle(m) {
    const { id, method, params } = m;
    const reply = result => id !== undefined && write({ jsonrpc: '2.0', id, result });
    switch (method) {
      case 'initialize': {
        const v = params && PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[1];
        return reply({ protocolVersion: v, capabilities: { tools: {} }, serverInfo: { name: 'conductor-devices', version: VERSION }, instructions: INSTRUCTIONS });
      }
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools });
      case 'tools/call': {
        try { return reply({ content: [{ type: 'text', text: await client.call(params && params.name, (params && params.arguments) || {}) }] }); }
        catch (e) { return reply({ content: [{ type: 'text', text: String(e.message || e) }], isError: true }); }
      }
      case 'resources/list': return reply({ resources: [] });
      case 'prompts/list': return reply({ prompts: [] });
      default:
        if (id === undefined) return;
        return write({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
    }
  }
  let buf = '';
  input.setEncoding('utf8');
  input.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m && typeof m === 'object' && !Array.isArray(m)) handle(m).catch(() => {});
    }
  });
  input.on('end', () => process.exit(0));
}

if (require.main === module) {
  const env = loadEnv();
  // nothing to offer when sync is off or inside a delegated worker
  const tools = env.CONDUCTOR_SYNC === '1' && env.CONDUCTOR_ROLE !== 'worker' ? TOOLS : [];
  serve({ client: createClient({ port: Number(env.CONDUCTOR_PANEL_PORT) || 4747 }), tools });
}

module.exports = { createClient, serve, TOOLS, INSTRUCTIONS };
