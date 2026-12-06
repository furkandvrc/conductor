'use strict';
// What a paired computer may do on this one (Devices page, CONDUCTOR_REMOTE):
//   off   nothing (the default)
//   read  system and Conductor info, list folders, read files
//   full  read, plus run shell commands, write files and start Claude Code tasks here
// The level is decided here, on the computer the work happens on, never by the asking side.
// Reading never reaches credential stores (SSH, cloud CLIs, .env files, keys, Claude's own sign-in,
// this plugin's sync identity); a shell command can, which is why commands need "full".
// Every call is written to sync/remote.log and shown on the Devices page.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const BIN = require('./bin');

const MAX_READ = 1 << 20;
const MAX_LIST = 2000;
const MAX_OUT = 4 << 20;
const MAX_JOBS = 4;
const LEVELS = { off: 0, read: 1, full: 2 };
const NEEDS = { r_info: 1, r_ls: 1, r_read: 1, r_exec: 2, r_claude: 2, r_job: 2, r_stop: 2, r_write: 2 };

// Paths no paired computer may read or write, whatever the level (relative to home, lowercase).
const SECRET_DIRS = ['.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker', '.config/gh', '.config/gcloud', '.config/conductor',
  '.claude/conductor/sync', 'library/keychains', 'appdata/roaming/microsoft/credentials', 'appdata/local/microsoft/credentials'];
const SECRET_FILES = ['.netrc', '.npmrc', '.pypirc', '.git-credentials', '.claude/.credentials.json', '.claude.json'];
const SECRET_NAME = /^(\.env(\..*)?|id_[a-z0-9]+(\.pub)?|.*\.(pem|key|p12|pfx|keystore|jks)|credentials(\.json)?|secrets?\.(json|ya?ml|toml))$/i;

function createRemoteHost(opts = {}) {
  const home = opts.home || os.homedir();
  const level = () => LEVELS[String((opts.level && opts.level()) || 'off')] || 0;
  const logFile = opts.logFile;
  const jobs = new Map();
  const norm = p => path.resolve(p).replace(/\\/g, '/').toLowerCase();
  // the home folder as given and as resolved (macOS: /var → /private/var), so a secret is matched either way
  const homes = [...new Set([norm(home), (() => { try { return norm(fs.realpathSync(home)); } catch { return norm(home); } })()])];

  function audit(peer, op, what) {
    const rec = { t: Date.now(), peer, op, what: String(what || '').slice(0, 300) };
    if (logFile) { try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.appendFileSync(logFile, JSON.stringify(rec) + '\n'); } catch {} }
    if (opts.onAction && (op === 'r_exec' || op === 'r_claude' || op === 'r_write')) { try { opts.onAction(rec); } catch {} }
  }
  function recent(n = 30) {
    try { return fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-n).reverse().map(l => JSON.parse(l)); } catch { return []; }
  }

  // An absolute path the asking side may touch; ~ is this computer's home.
  function allowed(p) {
    let s = String(p || '').trim();
    if (!s) throw new Error('give a path');
    if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(home, s.slice(1));
    if (!path.isAbsolute(s)) throw new Error('give an absolute path (or one starting with ~)');
    let real = path.resolve(s);
    try { real = fs.realpathSync(real); } catch {}
    const n = norm(real);
    for (const h of homes) {
      const rel = n === h ? '' : n.startsWith(h + '/') ? n.slice(h.length + 1) : null;
      if (rel != null && (SECRET_DIRS.some(d => rel === d || rel.startsWith(d + '/')) || SECRET_FILES.includes(rel))) throw new Error('that path holds credentials and is never shared');
    }
    if (SECRET_NAME.test(path.basename(real))) throw new Error('that file looks like a secret and is never shared');
    return real;
  }

  async function info() {
    const env = BIN.withPath(process.env, BIN.extraDirs(home));
    const workers = (opts.workers ? opts.workers() : []).map(w => ({ ...w, path: w.cli ? BIN.which(w.cli, env) : null }));
    const run = (cmd, args) => new Promise(r => {
      const c = BIN.command(cmd, args, env);
      const ch = spawn(c.file, c.args, { ...c.options, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let o = ''; const t = setTimeout(() => ch.kill(), 5000);
      ch.stdout.on('data', d => { o += d; }); ch.on('error', () => r('')); ch.on('close', () => { clearTimeout(t); r(o.trim().split('\n')[0] || ''); });
    });
    return {
      platform: process.platform, release: os.release(), arch: process.arch, host: os.hostname(), user: os.userInfo().username, home,
      shell: process.platform === 'win32' ? 'powershell' : (process.env.SHELL || '/bin/sh'), node: process.version,
      conductor: opts.version || '', claude: BIN.which('claude', env) ? await run('claude', ['--version']) : '',
      git: BIN.which('git', env) ? await run('git', ['--version']) : '',
      dashboard: opts.dashboard ? opts.dashboard() : null,
      workers, projects: opts.projects ? await opts.projects() : [],
      path: String(env[Object.keys(env).find(k => k.toUpperCase() === 'PATH')] || '').split(path.delimiter).filter(Boolean),
      level: Object.keys(LEVELS)[level()],
    };
  }

  function startJob(kind, file, args, cwd, timeoutSec, stdin) {
    for (const [id, j] of jobs) if (j.done && Date.now() - j.ended > 3600e3) jobs.delete(id);
    if ([...jobs.values()].filter(j => !j.done).length >= MAX_JOBS) throw new Error(`already ${MAX_JOBS} jobs running here; wait or stop one`);
    const env = BIN.withPath({ ...process.env }, BIN.extraDirs(home));
    const c = BIN.command(file, args, env);
    const id = crypto.randomBytes(6).toString('hex');
    const j = { id, kind, started: Date.now(), out: '', base: 0, done: false, rc: null, ended: 0, cwd };
    const add = d => { j.out += d; if (j.out.length > MAX_OUT) { const cut = j.out.length - MAX_OUT; j.out = j.out.slice(cut); j.base += cut; } };
    const ch = spawn(c.file, c.args, { ...c.options, cwd, env, stdio: [stdin != null ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    j.child = ch;
    ch.stdout.on('data', d => add(String(d)));
    ch.stderr.on('data', d => add(String(d)));
    if (stdin != null) { ch.stdin.on('error', () => {}); ch.stdin.end(stdin); }
    const t = setTimeout(() => { add(`\n[conductor: stopped after ${timeoutSec}s]\n`); ch.kill(); }, timeoutSec * 1000);
    ch.on('error', e => add(`\n[conductor: ${e.message}]\n`));
    ch.on('close', code => { clearTimeout(t); j.done = true; j.rc = code; j.ended = Date.now(); });
    jobs.set(id, j);
    return j;
  }
  // The job's output from `from` on; waits up to `wait` seconds for it to finish.
  async function jobView(j, from = 0, wait = 0) {
    const until = Date.now() + Math.max(0, Math.min(15, Number(wait) || 0)) * 1000;
    while (!j.done && Date.now() < until) await new Promise(r => setTimeout(r, 250));
    const start = Math.max(Number(from) || 0, j.base);
    return { job: j.id, kind: j.kind, done: j.done, rc: j.rc, secs: Math.round(((j.ended || Date.now()) - j.started) / 1000), from: start, next: j.base + j.out.length, dropped: start > (Number(from) || 0), output: j.out.slice(start - j.base) };
  }
  const dirOf = cwd => { const d = cwd ? allowed(cwd) : home; if (!fs.statSync(d).isDirectory()) throw new Error('cwd is not a folder'); return d; };

  // → [head, raw] for one request of a paired computer, or throws.
  async function handle(peer, head) {
    const need = NEEDS[head.op];
    if (!need) throw new Error('unknown op');
    if (level() < need) {
      throw new Error(level() === 0
        ? 'remote access is off on that computer: turn it on in its dashboard → Devices → What paired computers may do here'
        : 'that computer allows reading only: running commands or tasks needs "full" in its dashboard → Devices');
    }
    switch (head.op) {
      case 'r_info': audit(peer, head.op, ''); return [{ ok: true, info: await info() }];
      case 'r_ls': {
        const d = allowed(head.path);
        audit(peer, head.op, d);
        const ents = fs.readdirSync(d, { withFileTypes: true }).slice(0, MAX_LIST).map(e => {
          let st = null; try { st = fs.statSync(path.join(d, e.name)); } catch {}
          return { name: e.name, type: e.isDirectory() ? 'dir' : e.isFile() ? 'file' : e.isSymbolicLink() ? 'link' : 'other', size: st ? st.size : null, mtime: st ? Math.floor(st.mtimeMs) : null };
        });
        return [{ ok: true, path: d, entries: ents, truncated: ents.length >= MAX_LIST }];
      }
      case 'r_read': {
        const f = allowed(head.path);
        const st = fs.statSync(f);
        if (!st.isFile()) throw new Error('not a file');
        audit(peer, head.op, f);
        const off = Math.max(0, Number(head.offset) || 0), len = Math.max(0, Math.min(MAX_READ, Number(head.max) || MAX_READ, st.size - off));
        const buf = Buffer.alloc(len);
        const fd = fs.openSync(f, 'r');
        try { fs.readSync(fd, buf, 0, len, off); } finally { fs.closeSync(fd); }
        return [{ ok: true, path: f, size: st.size, offset: off, n: len }, buf];
      }
      case 'r_write': {
        const f = allowed(head.path);
        audit(peer, head.op, f);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, String(head.content == null ? '' : head.content));
        return [{ ok: true, path: f, bytes: Buffer.byteLength(String(head.content || '')) }];
      }
      case 'r_exec': {
        const cmd = String(head.command || '');
        if (!cmd.trim()) throw new Error('give a command');
        const cwd = dirOf(head.cwd);
        audit(peer, head.op, `${cwd}$ ${cmd}`);
        const timeout = Math.max(5, Math.min(7200, Number(head.timeout) || 600));
        const j = process.platform === 'win32'
          ? startJob('shell', 'powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], cwd, timeout)
          : startJob('shell', process.env.SHELL || '/bin/bash', ['-lc', cmd], cwd, timeout);
        return [{ ok: true, ...(await jobView(j, 0, head.wait)) }];
      }
      case 'r_claude': {
        const prompt = String(head.prompt || '');
        if (!prompt.trim()) throw new Error('give the task');
        const cwd = dirOf(head.cwd);
        audit(peer, head.op, `${cwd}: ${prompt}`);
        const args = ['-p', '--permission-mode', 'bypassPermissions'];
        if (head.model && /^[\w.:@\/-]{1,80}$/.test(head.model)) args.push('--model', head.model);
        const j = startJob('claude', 'claude', args, cwd, Math.max(30, Math.min(7200, Number(head.timeout) || 3600)), prompt);
        return [{ ok: true, ...(await jobView(j, 0, head.wait)) }];
      }
      case 'r_job': {
        const j = jobs.get(String(head.job || ''));
        if (!j) throw new Error('no such job here (jobs are kept for an hour after they end)');
        return [{ ok: true, ...(await jobView(j, head.from, head.wait)) }];
      }
      case 'r_stop': {
        const j = jobs.get(String(head.job || ''));
        if (!j) throw new Error('no such job');
        audit(peer, head.op, j.id);
        if (!j.done) j.child.kill();
        return [{ ok: true, job: j.id }];
      }
    }
    throw new Error('unknown op');
  }

  return { handle, recent, allowed, level: () => Object.keys(LEVELS)[level()], jobs };
}

module.exports = { createRemoteHost, LEVELS };
