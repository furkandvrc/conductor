'use strict';
// The user's projects across their computers: what each one is (app, game, site…), where it stands
// (idea, in development, testing, in review, live), what is being done in it now, and the numbers
// of the services it is connected to (lib/integrations.js).
//
//   ~/.config/conductor/projects.json      what the user, Claude or Codex said about each project (shared with paired computers)
//   ~/.config/conductor/integrations.json  connections with their keys (mode 600; never leaves this computer)
//   ~/.claude/conductor/project-data.json  the last numbers each connection returned, and the summaries
//
// Projects are found by themselves: every folder Claude Code worked in here, plus those of paired
// computers. Keys match lib/sync.js (git:<remote>[/sub] or dir:<folder name>), so one project on two
// computers is one card.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, execFile, spawn } = require('child_process');
const C = require('./integrations');

const KINDS = ['app', 'game', 'web', 'api', 'tool', 'library', 'other'];
const STAGES = ['idea', 'dev', 'test', 'review', 'live', 'paused'];
const META = ['name', 'kind', 'stage', 'platforms', 'description', 'links', 'hidden', 'partOf'];
// Folders people keep their code in (relative to home): their sub-folders that are git repositories
// or look like a project are projects too, even before Claude Code or Codex worked in them.
const CODE_DIRS = ['Desktop', 'Documents', 'Documents/projects', 'Documents/Projects', 'Documents/GitHub', 'Documents/code', 'projects', 'Projects', 'code', 'Code',
  'dev', 'Dev', 'src', 'repos', 'source/repos', 'Developer', 'GitHub', 'workspace', 'Workspace', 'StudioProjects', 'AndroidStudioProjects', 'UnityProjects', 'Godot', 'Games', 'games'];

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeJson(f, v, mode) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 1), mode ? { mode } : undefined);
  fs.renameSync(tmp, f);
  if (mode) try { fs.chmodSync(f, mode); } catch {}
}

const { normRemote } = require('./sync');
// The key of the project in a folder, as lib/sync.js computes it.
function keyOf(root) {
  const git = args => { try { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true }).trim(); } catch { return ''; } };
  const top = git(['rev-parse', '--show-toplevel']);
  const remote = top ? normRemote(git(['config', '--get', 'remote.origin.url'])) : '';
  if (remote) {
    const sub = path.relative(path.resolve(top), path.resolve(root)).split(path.sep).join('/');
    return `git:${remote}${sub ? '/' + sub : ''}`;
  }
  return `dir:${path.basename(path.resolve(root)).toLowerCase()}`;
}

const gitAsync = (root, args) => new Promise(r => execFile('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 5000, windowsHide: true }, (e, out) => r(e ? '' : String(out).trim())));
async function keyOfAsync(root) {
  const top = await gitAsync(root, ['rev-parse', '--show-toplevel']);
  const remote = top ? normRemote(await gitAsync(root, ['config', '--get', 'remote.origin.url'])) : '';
  if (remote) {
    const sub = path.relative(path.resolve(top), path.resolve(root)).split(path.sep).join('/');
    return `git:${remote}${sub ? '/' + sub : ''}`;
  }
  return `dir:${path.basename(path.resolve(root)).toLowerCase()}`;
}

// A first guess of what a folder holds, from the files at its top.
function detect(root) {
  const has = f => { try { return fs.existsSync(path.join(root, f)); } catch { return false; } };
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch {}
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const ls = (() => { try { return fs.readdirSync(root); } catch { return []; } })();
  const platforms = new Set();
  let kind = '';
  if (has('project.godot') || (has('Assets') && has('ProjectSettings')) || ls.some(f => f.endsWith('.uproject'))) {
    kind = 'game';
    if (has('export_presets.cfg')) { try { const t = fs.readFileSync(path.join(root, 'export_presets.cfg'), 'utf8'); for (const [re, p] of [[/platform="Android"/, 'android'], [/platform="iOS"/, 'ios'], [/platform="Web"/, 'web'], [/platform="Windows Desktop"/, 'windows'], [/platform="macOS"/, 'macos'], [/platform="Linux/, 'linux']]) if (re.test(t)) platforms.add(p); } catch {} }
  } else if (has('pubspec.yaml')) {
    kind = 'app';
    for (const p of ['ios', 'android', 'web', 'macos', 'windows']) if (has(p)) platforms.add(p);
  } else if (deps['react-native'] || deps.expo) {
    kind = 'app'; platforms.add('ios'); platforms.add('android');
  } else if (ls.some(f => f.endsWith('.xcodeproj') || f.endsWith('.xcworkspace'))) {
    kind = 'app'; platforms.add('ios');
  } else if (has('app/build.gradle') || has('app/build.gradle.kts')) {
    kind = 'app'; platforms.add('android');
  } else if (deps.next || deps.nuxt || deps.astro || deps.vite || deps['@sveltejs/kit'] || has('index.html')) {
    kind = 'web'; platforms.add('web');
  } else if (deps.express || deps.fastify || deps.hono || has('Dockerfile')) {
    kind = 'api';
  } else if (pkg.bin || has('.claude-plugin') || has('Cargo.toml') || has('go.mod')) {
    kind = 'tool';
  }
  if (has('.claude-plugin') || has('.codex-plugin')) kind = 'tool';
  return { kind, platforms: [...platforms] };
}

// What has been going on lately in a project's sessions, for the summary: per recent session its
// title, the developer's last requests and the assistant's last replies (oldest session first).
function recentContext(projectDir, sessions = 3) {
  const files = (() => { try { return fs.readdirSync(projectDir).filter(f => f.endsWith('.jsonl')).map(f => ({ f, t: fs.statSync(path.join(projectDir, f)).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, sessions); } catch { return []; } })();
  const blocks = [];
  for (const { f, t } of files) {
    let text = '';
    try {
      const fd = fs.openSync(path.join(projectDir, f), 'r');
      try { const size = fs.fstatSync(fd).size, len = Math.min(size, 4 << 20); const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len); text = buf.toString('utf8'); } finally { fs.closeSync(fd); }
    } catch { continue; }
    let title = '';
    const turns = [];
    for (const line of text.split('\n')) {
      if (line.includes('"type":"ai-title"')) { try { title = JSON.parse(line).aiTitle || title; } catch {} continue; }
      const user = line.includes('"type":"user"'), bot = line.includes('"type":"assistant"');
      if (!user && !bot) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o.isMeta || o.isSidechain || o.isCompactSummary) continue;
      const c = o.message && o.message.content;
      const parts = typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter(x => x && x.type === 'text').map(x => x.text) : [];
      const t2 = parts.join(' ').replace(/\s+/g, ' ').trim();
      if (!t2 || /^<|^\[Request interrupted|^Caveat:|^This session is being continued/.test(t2)) continue;
      turns.push(`${user ? 'Developer' : 'Assistant'}: ${t2.slice(0, user ? 400 : 500)}`);
    }
    const last = [...turns.filter(x => x.startsWith('Developer')).slice(-5), ...turns.filter(x => x.startsWith('Assistant')).slice(-2)];
    if (last.length) blocks.unshift(`Session${title ? ` "${title}"` : ''}, last active ${new Date(t).toISOString().slice(0, 16).replace('T', ' ')}:\n${last.join('\n')}`);
  }
  return blocks;
}
const recentPrompts = recentContext;

function createPortfolio(opts) {
  const home = opts.home || os.homedir();
  const configDir = opts.configDir || path.join(home, '.config', 'conductor');
  const stateDir = opts.stateDir || path.join(home, '.claude', 'conductor');
  const TEMP = opts.tempPattern || /^(\/private)?\/tmp(\/|$)|^(\/private)?\/var\/folders\/|\/appdata\/local\/temp(\/|$)/; // sessions in temp folders are scratch, not projects
  const projectsDir = opts.projectsDir || path.join(home, '.claude', 'projects');
  const files = { meta: path.join(configDir, 'projects.json'), conns: path.join(configDir, 'integrations.json'), data: path.join(stateDir, 'project-data.json') };
  const device = () => (opts.deviceName ? opts.deviceName() : os.hostname());
  const now = () => Date.now();
  const log = opts.log || (() => {});

  const loadMeta = () => readJson(files.meta, { projects: {} }).projects || {};
  const saveMeta = m => writeJson(files.meta, { projects: m });
  const loadConns = () => readJson(files.conns, {}) || {};
  const saveConns = c => writeJson(files.conns, c, 0o600);
  const loadData = () => readJson(files.data, { results: {}, summaries: {} });
  const saveData = d => writeJson(files.data, d);

  // Change what is known about a project (from the dashboard, the CLI or a paired computer).
  function setMeta(key, patch, at = now()) {
    if (!key || typeof key !== 'string' || key.length > 300) throw new Error('bad project');
    const m = loadMeta();
    const cur = m[key] || {};
    const next = { ...cur };
    for (const k of META) if (patch[k] !== undefined) next[k] = clean(k, patch[k]);
    if (next.partOf === key) throw new Error('a project cannot be a part of itself');
    if (patch.summary !== undefined) next.note = { text: String(patch.summary || '').slice(0, 1200), at, by: patch.by || device() };
    next.updated = at;
    m[key] = next;
    saveMeta(m);
    return next;
  }
  function clean(k, v) {
    if (k === 'kind') { if (v && !KINDS.includes(v)) throw new Error(`kind is one of ${KINDS.join(', ')}`); return v || ''; }
    if (k === 'stage') { if (v && !STAGES.includes(v)) throw new Error(`stage is one of ${STAGES.join(', ')}`); return v || ''; }
    if (k === 'platforms') return (Array.isArray(v) ? v : String(v || '').split(',')).map(s => String(s).trim().toLowerCase()).filter(s => /^[a-z0-9.-]{1,20}$/.test(s)).slice(0, 12);
    if (k === 'links') return (Array.isArray(v) ? v : []).map(l => ({ label: String(l.label || '').slice(0, 40), url: String(l.url || '') })).filter(l => /^https?:\/\//.test(l.url)).slice(0, 12);
    if (k === 'hidden') return !!v;
    if (k === 'partOf') { const p = String(v || ''); if (p && !/^(git|dir):.{1,290}$/.test(p)) throw new Error('partOf is the key of another project'); return p; }
    return String(v || '').slice(0, k === 'description' ? 600 : 80);
  }

  // A paired computer's view: adopt what it knows that is newer; keep its latest numbers to show.
  function merge(peerName, snap) {
    if (!snap || typeof snap !== 'object') return;
    const m = loadMeta();
    let changed = false;
    for (const [key, p] of Object.entries(snap.meta || {})) {
      if (!p || typeof p !== 'object' || typeof key !== 'string') continue;
      const cur = m[key];
      if (!cur || (Number(p.updated) || 0) > (Number(cur.updated) || 0)) {
        const next = {};
        for (const k of META) if (p[k] !== undefined) { try { next[k] = clean(k, p[k]); } catch {} }
        if (p.note && typeof p.note.text === 'string') next.note = { text: p.note.text.slice(0, 1200), at: Number(p.note.at) || 0, by: String(p.note.by || peerName).slice(0, 40) };
        next.updated = Number(p.updated) || 0;
        m[key] = next; changed = true;
      }
    }
    if (changed) saveMeta(m);
    const d = loadData();
    d.peers = d.peers || {};
    const projects = (Array.isArray(snap.projects) ? snap.projects : []).slice(0, 600).filter(p => p && typeof p.key === 'string' && p.key.length < 300).map(p => ({
      key: p.key, label: String(p.label || '').slice(0, 80), root: String(p.root || '').slice(0, 400), last: Number(p.last) || 0,
      git: p.git && typeof p.git === 'object' ? { branch: String(p.git.branch || '').slice(0, 80), dirty: Number(p.git.dirty) || 0, ahead: Number(p.git.ahead) || 0, behind: Number(p.git.behind) || 0 } : null,
    }));
    d.peers[peerName] = { at: now(), platform: String(snap.platform || '').slice(0, 20), results: snap.results || {}, summaries: snap.summaries || {}, projects };
    saveData(d);
  }
  // What this computer tells a paired one: no keys, only what they produced.
  function snapshot() {
    const d = loadData();
    return { device: device(), meta: loadMeta(), results: d.results || {}, summaries: d.summaries || {} };
  }

  // ── connections ──
  function connections(key) { return (loadConns()[key] || []).map(C.publicView); }
  function saveConnection(key, b) {
    const errs = [];
    const all = loadConns(), list = all[key] || [];
    const cur = b.id ? list.find(c => c.id === b.id) : null;
    const type = cur ? cur.type : b.type;
    const fields = { ...((cur && cur.fields) || {}) };
    for (const [k, v] of Object.entries(b.fields || {})) if (v !== '••••') fields[k] = String(v).slice(0, 20000);
    errs.push(...C.validate(type, fields));
    if (errs.length) return { errors: errs };
    const conn = { id: cur ? cur.id : crypto.randomBytes(5).toString('hex'), type, label: String(b.label || '').slice(0, 40), fields };
    all[key] = cur ? list.map(c => (c.id === cur.id ? conn : c)) : [...list, conn];
    saveConns(all);
    return { id: conn.id };
  }
  function deleteConnection(key, id) {
    const all = loadConns();
    all[key] = (all[key] || []).filter(c => c.id !== id);
    if (!all[key].length) delete all[key];
    saveConns(all);
    const d = loadData(); if (d.results[key]) { delete d.results[key][id]; saveData(d); }
  }

  // Run a project's connections (and GitHub, by itself, for a GitHub remote) and keep what they say.
  const running = new Map();
  async function refresh(key, info = {}) {
    if (running.has(key)) return running.get(key);
    const job = (async () => {
      const list = [...(loadConns()[key] || [])];
      const gh = /^git:github\.com\/([\w.-]+\/[\w.-]+)/.exec(key);
      if (gh && !list.some(c => c.type === 'github') && opts.autoGithub !== false) list.push({ id: 'auto-github', type: 'github', fields: {}, auto: true });
      const ctx = { ...(opts.ctx || C.defaultCtx()), root: info.root || '', githubRepo: gh ? gh[1] : '' };
      const out = {};
      await Promise.all(list.map(async c => {
        try { out[c.id] = { at: now(), ok: true, type: c.type, ...(await C.run(c, ctx)) }; }
        catch (e) { out[c.id] = { at: now(), ok: false, type: c.type, error: String(e.message || e).slice(0, 300) }; }
      }));
      const d = loadData();
      d.results[key] = out;
      saveData(d);
      return out;
    })().finally(() => running.delete(key));
    running.set(key, job);
    return job;
  }

  // ── summaries: what is being done in the project now, in the language the user works in there ──
  const summarizing = new Map();
  function summarize(key, dirs) {
    if (summarizing.has(key)) return summarizing.get(key);
    const job = (async () => {
      const blocks = [];
      for (const d of dirs) blocks.push(...recentContext(path.join(projectsDir, d)));
      if (!blocks.length) throw new Error('no conversations in this project on this computer yet');
      const ask = `Below is what happened lately in one software project, taken from the developer's sessions with their coding assistant (oldest first).\n\n${blocks.join('\n\n').slice(-9000)}\n\nIn at most 60 words (two or three short sentences), say what is being worked on in this project right now and what is next. Write about the project, not about the assistant. Use the language the developer writes in above (if the developer writes Turkish, answer in Turkish). Plain text, no preamble, no lists, no quotes.`;
      const text = (await (opts.summarizer || claudeSummarizer)(ask)).trim().slice(0, 900);
      if (!text) throw new Error('the model returned nothing');
      const d = loadData();
      d.summaries[key] = { text, at: now(), by: device() };
      saveData(d);
      return d.summaries[key];
    })().finally(() => summarizing.delete(key));
    summarizing.set(key, job);
    return job;
  }
  // Claude Code, headless, on its smallest model, in a folder of its own so the run is not a project.
  function claudeSummarizer(prompt) {
    const BIN = require('./bin');
    const env = { ...BIN.withPath(process.env, BIN.extraDirs(home)), CONDUCTOR_ROLE: 'worker' };
    const cwd = path.join(stateDir, 'summaries');
    fs.mkdirSync(cwd, { recursive: true });
    const c = BIN.command('claude', ['-p', '--model', opts.summaryModel || 'haiku', '--tools', '', '--strict-mcp-config', '--no-session-persistence'], env);
    return new Promise((res, rej) => {
      const ch = spawn(c.file, c.args, { ...c.options, cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '', err = '';
      const t = setTimeout(() => ch.kill(), 120000);
      ch.stdout.on('data', d => { out += d; }); ch.stderr.on('data', d => { err += d; });
      ch.on('error', e => { clearTimeout(t); rej(new Error(`claude could not start: ${e.message}`)); });
      ch.on('close', code => { clearTimeout(t); code === 0 ? res(out) : rej(new Error((err || out).trim().split('\n').pop() || `claude exited ${code}`)); });
      ch.stdin.on('error', () => {}); ch.stdin.end(prompt);
    });
  }

  // ── projects found on disk: code folders and the folders Codex worked in (cached 10 minutes) ──
  let found = { at: 0, list: [], running: null };
  function codexRoots() {
    const base = opts.codexDir || path.join(home, '.codex', 'sessions'), since = now() - 90 * 86400e3, out = new Map();
    const walk = (d, depth) => {
      let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (depth < 3) walk(p, depth + 1); continue; }
        if (!e.name.endsWith('.jsonl')) continue;
        let st; try { st = fs.statSync(p); } catch { continue; }
        if (st.mtimeMs < since) continue;
        let first = '';
        try { const fd = fs.openSync(p, 'r'); const b = Buffer.alloc(16384); const n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd); first = b.slice(0, n).toString('utf8').split('\n')[0]; } catch { continue; }
        let cwd = '';
        try { const j = JSON.parse(first); cwd = (j.payload && j.payload.cwd) || j.cwd || ''; } catch { const m = first.match(/"cwd":"((?:[^"\\]|\\.)*)"/); if (m) { try { cwd = JSON.parse('"' + m[1] + '"'); } catch {} } }
        if (cwd && typeof cwd === 'string') out.set(cwd, Math.max(out.get(cwd) || 0, st.mtimeMs));
      }
    };
    walk(base, 0);
    return [...out].filter(([r]) => { try { return fs.statSync(r).isDirectory(); } catch { return false; } }).map(([root, t]) => ({ root, t }));
  }
  function discover(force) {
    if (!force && found.at && now() - found.at < 10 * 60e3) return Promise.resolve(found.list);
    if (found.running) return found.running;
    found.running = (async () => {
      const roots = new Map();
      const add = (r, t) => { const k = path.resolve(r); if ((roots.get(k) || -1) < t) roots.set(k, t); };
      // the real path, so Projects and projects on a case-insensitive disk are read once
      const real = d => { try { return fs.realpathSync.native(d); } catch { return null; } };
      for (const d of new Set([...CODE_DIRS.map(x => path.join(home, x)), ...(opts.scanDirs || [])].map(real).filter(Boolean))) {
        let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
        for (const e of ents) {
          if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || roots.size >= 400) continue;
          const r = path.join(d, e.name);
          let t = 0, git = false;
          try { t = fs.statSync(r).mtimeMs; } catch { continue; }
          try { t = Math.max(t, fs.statSync(path.join(r, '.git', 'index')).mtimeMs); git = true; } catch { try { git = fs.existsSync(path.join(r, '.git')); } catch {} }
          if (git || detect(r).kind) add(r, t);
        }
      }
      for (const c of codexRoots()) add(c.root, c.t);
      const all = [...roots], out = [];
      for (let i = 0; i < all.length; i += 8) out.push(...await Promise.all(all.slice(i, i + 8).map(async ([root, t]) => ({ root, key: await keyOfAsync(root), label: path.basename(root), mtime: Math.floor(t) }))));
      found = { at: now(), list: out, running: null };
      return out;
    })().catch(e => { found.running = null; log(`project scan: ${e.message}`); return found.list; });
    return found.running;
  }

  // ── the list the dashboard shows ──
  // local: [{ dir, root, key, label, mtime, git }] (lib/sync.js catalog); peers: sync status peers.
  // local: Claude Code's folders here; found: discover(); peers: sync status peers (the project lists
  // paired computers sent with their cards are in project-data.json).
  async function list({ local = [], peers = [], found: disk = [] } = {}) {
    const meta = loadMeta(), conns = loadConns(), data = loadData();
    const map = new Map();
    const at = key => map.get(key) || map.set(key, { key, label: '', where: [], last: 0, sessions: [], dirs: [], root: '', git: null }).get(key);
    const me = device();
    // Not projects: home folders, Claude's own folders, temp and system folders, and a plain folder that
    // only holds other projects (~/projects). A card someone made for one of them still shows.
    const norm = r => String(r || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const peerLists = Object.entries(data.peers || {}).map(([name, pd]) => [name, pd, pd.projects || []]);
    const roots = [...local.map(p => p.root), ...disk.map(p => p.root), ...peers.flatMap(pr => (pr.projects || []).map(p => p.remoteRoot)), ...peerLists.flatMap(([, , l]) => l.map(p => p.root))].map(norm).filter(Boolean);
    const junk = (r, key) => {
      const n = norm(r);
      if (!n || meta[key]) return !n && !meta[key];
      if (n === norm(home) || /^(\/users\/[^/]+|\/home\/[^/]+|[a-z]:\/users\/[^/]+|\/root|\/|[a-z]:)$/.test(n)) return true;
      if (/\/\.claude(\/|$)/.test(n) || TEMP.test(n) || /\/appdata\/local\/temp(\/|$)/.test(n) || /^[a-z]:\/(windows|program files[^/]*)(\/|$)/.test(n)) return true;
      return /^dir:/.test(key) && roots.some(o => o.startsWith(n + '/'));
    };
    for (const p of local) {
      if (junk(p.root, p.key)) continue;
      const e = at(p.key);
      e.label = e.label || p.label;
      if (!e.where.some(w => w.device === me && w.root === p.root)) e.where.push({ device: me, root: p.root, here: true, git: p.git || null });
      e.last = Math.max(e.last, p.mtime || 0);
      e.dirs.push(p.dir);
      if (!e.root) { e.root = p.root; e.git = p.git || null; }
    }
    for (const peer of peers) {
      for (const p of peer.projects || []) {
        if (junk(p.remoteRoot, p.key)) continue;
        const e = at(p.key);
        e.label = e.label || p.label;
        e.where.push({ device: peer.name, root: p.remoteRoot, here: false, online: !!peer.online, platform: peer.platform, git: p.remoteGit || null });
        e.last = Math.max(e.last, p.last || 0);
      }
      for (const s of peer.sessions || []) {
        const p = (peer.projects || []).find(x => x.label === s.project);
        if (p && !junk(p.remoteRoot, p.key)) at(p.key).sessions.push({ title: s.title, at: s.mtime, device: peer.name });
      }
    }
    for (const p of disk) {
      if (junk(p.root, p.key)) continue;
      const e = at(p.key);
      e.label = e.label || p.label;
      if (!e.where.some(w => w.device === me)) e.where.push({ device: me, root: p.root, here: true, git: null });
      e.last = Math.max(e.last, p.mtime || 0);
      if (!e.root) e.root = p.root;
    }
    const peerBy = new Map(peers.map(p => [p.name, p]));
    for (const [name, pd, l] of peerLists) {
      for (const p of l) {
        if (junk(p.root, p.key)) continue;
        const e = at(p.key);
        e.label = e.label || p.label;
        if (!e.where.some(w => w.device === name)) { const pr = peerBy.get(name) || {}; e.where.push({ device: name, root: p.root, here: false, online: !!pr.online, platform: pr.platform || pd.platform || '', git: p.git || null }); }
        e.last = Math.max(e.last, p.last || 0);
      }
    }
    for (const key of Object.keys(meta)) at(key);
    for (const key of Object.keys(conns)) at(key);
    const peerData = Object.entries(data.peers || {});
    // a part of another project points at the top of its group
    const groupOf = key => {
      let k = (meta[key] || {}).partOf || '';
      const seen = new Set([key]);
      while (k && (meta[k] || {}).partOf && !seen.has(k)) { seen.add(k); k = meta[k].partOf; }
      return k && k !== key && map.has(k) && !seen.has(k) ? k : '';
    };
    const out = [];
    for (const e of map.values()) {
      const m = meta[e.key] || {};
      if (!e.label) e.label = m.name || e.key.replace(/^(git|dir):/, '').split('/').pop();
      const guess = e.root ? detect(e.root) : { kind: '', platforms: [] };
      // the newest summary, made here or on a paired computer
      let summary = (data.summaries || {})[e.key] || null;
      for (const [, pd] of peerData) { const s = (pd.summaries || {})[e.key]; if (s && (!summary || s.at > summary.at)) summary = s; }
      if (m.note && (!summary || m.note.at > summary.at)) summary = { ...m.note, written: true };
      // numbers: this computer's connections, else the newest a paired computer has
      let results = (data.results || {})[e.key] || {}, resultsFrom = '';
      if (!Object.keys(conns[e.key] || {}).length) {
        for (const [name, pd] of peerData) { const r = (pd.results || {})[e.key]; if (r && Object.keys(r).length && !Object.values(results).some(x => !x.auto)) { results = { ...results, ...r }; resultsFrom = name; } }
      }
      out.push({
        key: e.key, name: m.name || e.label, label: e.label, kind: m.kind || guess.kind || '', kindGuessed: !m.kind && !!guess.kind,
        stage: m.stage || '', platforms: (m.platforms && m.platforms.length ? m.platforms : guess.platforms) || [], description: m.description || '', links: m.links || [], hidden: !!m.hidden,
        where: e.where, last: e.last, root: e.root, git: e.git, dirs: e.dirs, sessions: e.sessions.sort((a, b) => b.at - a.at).slice(0, 4),
        summary, connections: (conns[e.key] || []).map(C.publicView), results, resultsFrom, updated: m.updated || 0, partOf: groupOf(e.key),
      });
    }
    return out.sort((a, b) => b.last - a.last);
  }

  return { list, discover, setMeta, merge, snapshot, connections, saveConnection, deleteConnection, refresh, summarize, files, loadData };
}

module.exports = { createPortfolio, keyOf, detect, recentPrompts, recentContext, normRemote, KINDS, STAGES };
