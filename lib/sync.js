'use strict';
// Conductor sync: continue a Claude Code session on another computer on the same network.
//
// Each computer runs this inside its dashboard. Computers find each other with a UDP broadcast on
// the local network, pair once (both screens show the same six-digit code; the user accepts on
// both) and from then on pull each other's Claude Code transcripts every few seconds over an
// encrypted channel: X25519 between the two device keys, AES-256-GCM for every request and reply.
// Only paired devices get an answer; nothing is ever pushed.
//
// What moves: for every project that exists on both computers (same git remote, or the same
// folder name when there is none), the session transcripts (~/.claude/projects/<dir>/<id>.jsonl),
// their subagent transcripts and saved tool outputs, and the project's auto-memory. Paths in them
// are rewritten from the other computer's project folder and home to this one's, so
// `claude --resume <id>` here picks the conversation up where it stopped there. Transcripts are
// merged line by line (each line has a uuid; Claude Code keeps them as a tree), so a session
// continued on both sides just branches, nothing is overwritten. Memory files: newest wins.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFile } = require('child_process');

const PROTO = 'conductor-sync';
const PROTO_V = 1;
const DEFAULT_PORT = 4749;
const BEACON_MS = 5000;
const PULL_MS = 15000;
const ONLINE_MS = 20000;
const CHUNK = 4 << 20;
const MAX_FILE = 256 << 20;
const MAX_LINE = 64 << 20;
const MAX_REQ = 64 << 10;
const MAX_REPLY = 96 << 20;
const SKEW_MS = 5 * 60e3;
const PAIR_TTL = 5 * 60e3;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEG_RE = /^[\w.@-]{1,160}$/;
const ID_RE = /^[0-9a-f]{16}$/;

const sha256 = b => crypto.createHash('sha256').update(b).digest();
const now = () => Date.now();
const cleanName = s => String(s || '').replace(/\.local$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'computer';

// This computer's name for the others: its host name, unless that is only an address.
function defaultName() {
  const hn = String(os.hostname() || '');
  if (hn && !/^[\d.]+$|^[\da-f:]+$|^localhost$/i.test(hn)) return cleanName(hn);
  if (process.platform === 'darwin') {
    try { const n = require('child_process').execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { timeout: 1500, encoding: 'utf8' }).trim(); if (n) return cleanName(n); } catch {}
  }
  return { darwin: 'Mac', win32: 'Windows-PC', linux: 'Linux' }[process.platform] || 'computer';
}
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ───────────── keys and the wire format ─────────────
const idOf = pubDer => sha256(pubDer).toString('hex').slice(0, 16);
function loadIdentity(file) {
  let d = readJson(file, null);
  if (!d || !d.priv || !d.pub) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
    const pub = publicKey.export({ type: 'spki', format: 'der' });
    d = { id: idOf(pub), pub: pub.toString('base64'), priv: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), created: now() };
    writeJson(file, d);
  }
  const pubDer = Buffer.from(d.pub, 'base64');
  return { id: idOf(pubDer), pub: d.pub, pubDer, key: crypto.createPrivateKey({ key: Buffer.from(d.priv, 'base64'), format: 'der', type: 'pkcs8' }) };
}
function peerPublicKey(b64) {
  const der = Buffer.from(String(b64 || ''), 'base64');
  if (der.length < 32 || der.length > 64) throw new Error('bad key');
  const k = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  if (k.asymmetricKeyType !== 'x25519') throw new Error('bad key type');
  return { der, k };
}
// One AES key per pair of devices, the same on both sides.
function pairKey(me, peerPubB64) {
  const { der, k } = peerPublicKey(peerPubB64);
  const secret = crypto.diffieHellman({ privateKey: me.key, publicKey: k });
  const salt = Buffer.concat([me.pubDer, der].sort(Buffer.compare));
  return Buffer.from(crypto.hkdfSync('sha256', secret, salt, 'conductor-sync v1', 32));
}
// The six digits both screens show while pairing. The initiator commits to its nonce before it sees
// the responder's, so a device in the middle cannot pick keys that make the two codes agree.
function pairCode(responderPub, initiatorPub, nResponder, nInitiator) {
  const h = sha256(Buffer.concat([Buffer.from(responderPub, 'base64'), Buffer.from(initiatorPub, 'base64'), nResponder, nInitiator]));
  return String(h.readUInt32BE(0) % 1e6).padStart(6, '0');
}
// plaintext = gzip(4-byte header length | header JSON | raw bytes); box = iv | ciphertext | tag
function seal(key, aad, head, raw) {
  const h = Buffer.from(JSON.stringify(head));
  const len = Buffer.alloc(4); len.writeUInt32BE(h.length);
  const plain = zlib.gzipSync(Buffer.concat([len, h, raw || Buffer.alloc(0)]), { level: 6 });
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
}
function unseal(key, aad, box) {
  if (box.length < 29) throw new Error('short message');
  const d = crypto.createDecipheriv('aes-256-gcm', key, box.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(box.subarray(box.length - 16));
  const plain = zlib.gunzipSync(Buffer.concat([d.update(box.subarray(12, box.length - 16)), d.final()]), { maxOutputLength: MAX_REPLY * 2 });
  const n = plain.readUInt32BE(0);
  return { head: JSON.parse(plain.subarray(4, 4 + n).toString('utf8')), raw: plain.subarray(4 + n) };
}

// ───────────── projects on this computer ─────────────
// Claude Code names a project's folder after its path: every character but a letter or digit → "-".
const projectDirName = root => (root.length > 200 ? null : root.replace(/[^a-zA-Z0-9]/g, '-'));
function normRemote(url) {
  let u = String(url || '').trim();
  if (!u) return '';
  u = u.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '').replace(/^([^/:]+):(?!\d+\/)/, '$1/').replace(/^([^/:]+):\d+\//, '$1/');
  return u.replace(/\.git\/?$/i, '').replace(/\/+$/, '').toLowerCase();
}
const git = (cwd, args) => new Promise(resolve => execFile('git', ['-C', cwd, ...args], { timeout: 4000, windowsHide: true, maxBuffer: 1 << 20 }, (e, out) => resolve(e ? null : String(out))));
// First cwd recorded in a transcript (the project folder the session ran in).
function cwdOf(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(256 << 10);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    for (const line of buf.subarray(0, n).toString('utf8').split('\n')) {
      const m = line.match(/"cwd":"((?:[^"\\]|\\.)*)"/);
      if (m) { try { return JSON.parse(`"${m[1]}"`); } catch {} }
    }
  } catch {} finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
  return null;
}

// Path rewriting between the two computers: their project folder and their home.
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function pathMapper(pairs) {
  const list = [];
  for (const [a, b] of pairs) {
    if (!a || b == null || a === b) continue;
    for (const v of new Set([a, a.replace(/\\/g, '/')])) list.push([new RegExp(reEsc(v) + '(?=$|[\\\\/\\s"\'`:;,)\\]}>|])', 'g'), b]);
  }
  if (!list.length) return x => x;
  const str = s => { for (const [re, b] of list) s = s.replace(re, () => b); return s; };
  const walk = v => (typeof v === 'string' ? str(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  return walk;
}
// Stable identity of a transcript line on both computers. A line with a uuid is that uuid. A metadata
// line without one (mode, title, last prompt…) is its content with this computer's folder and home
// taken out, the uuid line before it and how many times the same content came since: Claude Code
// repeats these lines and the last one counts, so repeats must survive. The keyer reads a file in
// order; state()/its third argument carry that position across reads.
function lineKeyer(root, home, from) {
  const canon = pathMapper([[root, '\u0000R'], [home, '\u0000H']]);
  let anchor = (from && from.anchor) || '';
  let seen = new Map(Object.entries((from && from.seen) || {}));
  const key = o => {
    if (o && typeof o.uuid === 'string') { anchor = o.uuid; seen = new Map(); return 'u:' + o.uuid; }
    const h = sha256(JSON.stringify(canon(o))).toString('hex').slice(0, 32);
    const n = (seen.get(h) || 0) + 1;
    seen.set(h, n);
    return `h:${h}:${anchor}:${n}`;
  };
  key.state = () => ({ anchor, seen: Object.fromEntries(seen) });
  return key;
}

// Files of a project folder that travel: transcripts, their subagents and saved tool outputs, memory.
function shareable(dirPath, sinceMs) {
  const out = [];
  const add = (rel, kind) => {
    try {
      const st = fs.statSync(path.join(dirPath, ...rel.split('/')));
      if (!st.isFile() || st.size > MAX_FILE) return;
      if (kind !== 'lww' && st.mtimeMs < sinceMs) return;
      out.push({ rel, kind, size: st.size, mtime: Math.floor(st.mtimeMs) });
    } catch {}
  };
  let top = [];
  try { top = fs.readdirSync(dirPath, { withFileTypes: true }); } catch { return out; }
  for (const e of top) {
    if (e.isFile() && e.name.endsWith('.jsonl') && UUID_RE.test(e.name.slice(0, -6))) add(e.name, 'log');
    else if (e.isDirectory() && e.name === 'memory') {
      for (const f of safeList(path.join(dirPath, 'memory'))) if (f.isFile() && f.name.endsWith('.md') && SEG_RE.test(f.name)) add(`memory/${f.name}`, 'lww');
    } else if (e.isDirectory() && UUID_RE.test(e.name)) {
      for (const sub of ['subagents', 'tool-results']) {
        for (const f of safeList(path.join(dirPath, e.name, sub))) {
          if (!f.isFile() || !SEG_RE.test(f.name)) continue;
          add(`${e.name}/${sub}/${f.name}`, f.name.endsWith('.jsonl') ? 'log' : 'once');
        }
      }
    }
  }
  return out;
}
const safeList = d => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
function validRel(rel) {
  const s = String(rel || '').split('/');
  return s.length >= 1 && s.length <= 3 && s.every(x => SEG_RE.test(x) && x !== '.' && x !== '..');
}
// What a shared file is, from its path alone (never from what the other computer says):
// log = a transcript, merged line by line; lww = memory, newest wins; once = copied if missing.
function kindOf(rel) {
  if (!validRel(rel)) return null;
  const s = rel.split('/');
  if (s.length === 1) return s[0].endsWith('.jsonl') && UUID_RE.test(s[0].slice(0, -6)) ? 'log' : null;
  if (s.length === 2) return s[0] === 'memory' && s[1].endsWith('.md') ? 'lww' : null;
  if (!UUID_RE.test(s[0]) || (s[1] !== 'subagents' && s[1] !== 'tool-results')) return null;
  return s[2].endsWith('.jsonl') ? 'log' : 'once';
}

// ───────────── the sync engine ─────────────
function createSync(opts = {}) {
  const home = opts.home || os.homedir();
  const projectsDir = opts.projectsDir || path.join(home, '.claude', 'projects');
  const dir = path.join(opts.stateDir || path.join(home, '.claude', 'conductor'), 'sync');
  const files = { identity: path.join(dir, 'identity.json'), peers: path.join(dir, 'peers.json'), cursors: path.join(dir, 'cursors.json'), links: path.join(dir, 'links.json') };
  const log = opts.log || (() => {});
  const port = Number(opts.port) || DEFAULT_PORT;
  const beaconPort = Number(opts.beaconPort) || port;
  const days = Math.max(1, Math.min(365, Number(opts.days) || 14));
  const name = opts.name ? cleanName(opts.name) : defaultName();
  const gitInfo = opts.git || git;
  const quietMs = opts.quietMs ?? 3000;

  const me = loadIdentity(files.identity);
  let peers = readJson(files.peers, {}) || {};
  let cursors = readJson(files.cursors, {}) || {};
  // Projects of the other computer the user pointed at a folder here (no Claude session ran in it yet,
  // or its git remote / folder name differs): key → local folder.
  let links = readJson(files.links, {}) || {};
  const savePeers = () => writeJson(files.peers, peers);
  let cursorsDirty = false;
  const saveCursors = () => { if (cursorsDirty) { writeJson(files.cursors, cursors); cursorsDirty = false; } };
  const keys = new Map(); // peer id → AES key
  const keyFor = id => { if (!peers[id]) return null; if (!keys.has(id)) keys.set(id, pairKey(me, peers[id].pub)); return keys.get(id); };
  const discovered = new Map(); // id → { id, name, addr, port, seen }
  const incoming = new Map(); // pairing requests to this computer: id → { id, name, pub, commit, nonce, code, addr, t }
  const outgoing = new Map(); // pairing this computer started: id → { id, name, pub, addr, port, code, t }
  const live = new Map(); // peer id → { lastOk, lastError, waiting, manifest, pulled, busy }
  const seenNonces = new Map();
  let server = null, sock = null, timers = [], started = false;
  let pairHits = [];

  // ── catalog of this computer's projects ──
  const catCache = new Map(); // project dir → { mtime, root }
  const gitCache = new Map(); // root → { t, info }
  async function gitOf(root) {
    const c = gitCache.get(root);
    if (c && now() - c.t < 120e3) return c.info;
    let info = null;
    const rp = await gitInfo(root, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']);
    if (rp) {
      const [top, gdir, common] = rp.trim().split(/\r?\n/);
      const st = await gitInfo(root, ['status', '--porcelain=v1', '-b']);
      const remote = normRemote(await gitInfo(root, ['config', '--get', 'remote.origin.url']));
      const head = ((await gitInfo(root, ['rev-parse', '--short', 'HEAD'])) || '').trim();
      const lines = (st || '').split(/\r?\n/).filter(Boolean);
      const b = (lines[0] || '').replace(/^## /, '');
      info = {
        top, remote, head,
        worktree: !!(gdir && common && path.resolve(gdir) !== path.resolve(common)),
        sub: path.relative(top, root).split(path.sep).join('/'),
        branch: b.split('...')[0].replace(/^No commits yet on /, ''),
        ahead: Number((b.match(/ahead (\d+)/) || [])[1] || 0), behind: Number((b.match(/behind (\d+)/) || [])[1] || 0),
        dirty: Math.max(0, lines.length - 1),
      };
    }
    gitCache.set(root, { t: now(), info });
    return info;
  }
  async function catalog() {
    const out = [];
    for (const e of safeList(projectsDir)) {
      if (!e.isDirectory()) continue;
      const dirPath = path.join(projectsDir, e.name);
      const logs = safeList(dirPath).filter(f => f.isFile() && f.name.endsWith('.jsonl'));
      if (!logs.length) continue;
      let newest = null, mt = 0;
      for (const f of logs) { try { const m = fs.statSync(path.join(dirPath, f.name)).mtimeMs; if (m > mt) { mt = m; newest = f.name; } } catch {} }
      let c = catCache.get(e.name);
      if (!c || !c.root) { c = { root: cwdOf(path.join(dirPath, newest)) }; catCache.set(e.name, c); }
      const root = c.root;
      if (!root || /[\\/]\.claude[\\/]worktrees[\\/]/.test(root) || !fs.existsSync(root)) continue;
      const g = await gitOf(root);
      if (g && g.worktree) continue;
      const key = keyOfProject(g, root);
      const label = g && g.remote ? g.remote.split('/').pop() + (g.sub ? '/' + g.sub : '') : path.basename(root);
      out.push({ dir: e.name, root, key, label, mtime: Math.floor(mt), git: gitSummary(g) });
    }
    for (const [key, root] of Object.entries(links)) {
      if (out.some(p => p.key === key && p.root === root) || !fs.existsSync(root)) continue;
      const d = projectDirName(root);
      if (!d) continue;
      const g = await gitOf(root);
      out.push({ dir: d, root, key, label: path.basename(root), mtime: 1, git: gitSummary(g), linked: true });
    }
    return out;
  }
  const keyOfProject = (g, root) => (g && g.remote ? `git:${g.remote}${g.sub ? '/' + g.sub : ''}` : `dir:${path.basename(root).toLowerCase()}`);
  // A project of the other computer that has no Claude session here yet: look for its clone where it
  // usually is (the same place under the home folder, or next to this computer's other projects)
  // and link it when its git remote (or, without one, its name) matches.
  const autoTried = new Map();
  async function autoLink(rp, remoteHome, cat) {
    if (now() - (autoTried.get(rp.key) || 0) < 10 * 60e3) return false;
    autoTried.set(rp.key, now());
    const fwd = x => String(x || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const r = fwd(rp.root), hm = fwd(remoteHome);
    const base = r.split('/').pop();
    const cands = new Set();
    if (hm && r.toLowerCase().startsWith(hm.toLowerCase() + '/')) cands.add(path.join(home, ...r.slice(hm.length + 1).split('/')));
    for (const p of cat) cands.add(path.join(path.dirname(p.root), base));
    for (const c of cands) {
      try { if (!fs.statSync(c).isDirectory()) continue; } catch { continue; }
      const g = await gitOf(c);
      if ((g && g.worktree) || keyOfProject(g, c) !== rp.key || !projectDirName(c)) continue;
      links[rp.key] = c;
      writeJson(files.links, links);
      log(`sync: ${rp.label} is ${c} here`);
      return true;
    }
    return false;
  }
  const gitSummary = g => (g ? { branch: g.branch, head: g.head, dirty: g.dirty, ahead: g.ahead, behind: g.behind } : null);
  function link(key, root) {
    key = String(key || ''); root = String(root || '').trim();
    if (!/^(git|dir):[^\s]{1,300}$/.test(key)) throw new Error('bad project');
    if (!root) { delete links[key]; writeJson(files.links, links); return; }
    if (!path.isAbsolute(root)) throw new Error('give the full path of the folder');
    let st; try { st = fs.statSync(root); } catch { throw new Error('no such folder'); }
    if (!st.isDirectory()) throw new Error('not a folder');
    if (!projectDirName(root)) throw new Error('path too long');
    links[key] = path.resolve(root);
    writeJson(files.links, links);
    for (const id of Object.keys(peers)) kick(id);
  }
  // The local folder a project of the other computer lands in: the most recently used one with that key.
  const localFor = (cat, key) => cat.filter(p => p.key === key).sort((a, b) => b.mtime - a.mtime)[0] || null;

  // ── what this computer answers to a paired device ──
  async function manifest() {
    const since = now() - days * 864e5;
    const cat = await catalog();
    return { device: { id: me.id, name, platform: process.platform, home, remote: opts.remote ? opts.remote.level() : 'off' }, days, projects: cat.map(p => ({ ...p, files: shareable(path.join(projectsDir, p.dir), since) })) };
  }
  let lastManifest = { t: 0, m: null };
  // A device asking for the manifest gets a fresh one; its reads that follow are checked against it.
  async function cachedManifest(fresh) {
    if (!fresh && now() - lastManifest.t < 60e3 && lastManifest.m) return lastManifest.m;
    lastManifest = { t: now(), m: await manifest() };
    return lastManifest.m;
  }
  async function op(peerId, head) {
    switch (head.op) {
      case 'ping': return [{ ok: true, name }];
      case 'manifest': return [{ ok: true, manifest: await cachedManifest(true) }];
      // what this computer knows about the user's projects (lib/projects.js): no keys, only results
      case 'portfolio': return [{ ok: true, portfolio: opts.portfolio ? await opts.portfolio() : null }];
      case 'read': {
        if (!validRel(head.rel)) return [{ ok: false, error: 'not shared' }];
        const shared = m => m.projects.find(x => x.dir === head.dir && x.files.some(f => f.rel === head.rel));
        const p = shared(await cachedManifest()) || shared(await cachedManifest(true));
        if (!p) return [{ ok: false, error: 'not shared' }];
        const file = path.join(projectsDir, p.dir, ...head.rel.split('/'));
        const off = Math.max(0, Number(head.offset) || 0), max = Math.max(1, Math.min(CHUNK, Number(head.max) || CHUNK));
        const fd = fs.openSync(file, 'r');
        try {
          const size = fs.fstatSync(fd).size;
          const buf = Buffer.alloc(Math.max(0, Math.min(max, size - off)));
          const n = buf.length ? fs.readSync(fd, buf, 0, buf.length, off) : 0;
          return [{ ok: true, size, n }, buf.subarray(0, n)];
        } finally { fs.closeSync(fd); }
      }
      case 'bye':
        if (peers[peerId]) { delete peers[peerId]; keys.delete(peerId); savePeers(); log(`sync: ${peerId} unpaired itself`); }
        return [{ ok: true }];
      default:
        // remote access (lib/remotehost.js): what this computer allows is decided there
        if (String(head.op).startsWith('r_') && opts.remote) {
          try { return await opts.remote.handle(peers[peerId] ? peers[peerId].name : peerId, head); } catch (e) { return [{ ok: false, error: String(e.message || e) }]; }
        }
        return [{ ok: false, error: 'unknown op' }];
    }
  }

  // ── HTTP server on the local network ──
  const readBody = (req, max) => new Promise((resolve, reject) => {
    const parts = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
  const sendJson = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const addrOf = req => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  async function handle(req, res) {
    const p = (req.url || '').split('?')[0];
    if (req.method === 'GET' && p === '/hello') return sendJson(res, 200, { c: PROTO, v: PROTO_V, id: me.id, name, port, pub: me.pub });
    if (req.method !== 'POST') return sendJson(res, 404, { error: 'not found' });
    if (p === '/rpc') {
      const from = String(req.headers['x-from'] || '');
      const key = ID_RE.test(from) && keyFor(from);
      if (!key) { await readBody(req, MAX_REQ).catch(() => {}); return sendJson(res, 403, { error: 'not-paired' }); }
      let head;
      try { ({ head } = unseal(key, `req|${from}|${me.id}`, await readBody(req, MAX_REQ))); } catch { return sendJson(res, 400, { error: 'bad message' }); }
      if (Math.abs(now() - Number(head.ts)) > SKEW_MS) return sendJson(res, 400, { error: 'clock' });
      if (typeof head.n !== 'string' || !/^[0-9a-f]{32}$/.test(head.n) || typeof head.op !== 'string' || seenNonces.has(head.n)) return sendJson(res, 400, { error: 'replay' });
      seenNonces.set(head.n, now());
      const pr = peers[from];
      if (pr.addr !== addrOf(req)) { pr.addr = addrOf(req); savePeers(); }
      let out;
      try { out = await op(from, head); } catch (e) { out = [{ ok: false, error: String(e.message || e) }]; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
      return res.end(seal(key, `res|${me.id}|${from}|${head.n}`, out[0], out[1]));
    }
    if (p === '/pair/commit' || p === '/pair/reveal') {
      pairHits = pairHits.filter(t => now() - t < 60e3);
      if (pairHits.length >= 20) return sendJson(res, 429, { error: 'busy' });
      pairHits.push(now());
      let b;
      try { b = JSON.parse((await readBody(req, 8192)).toString('utf8')); } catch { return sendJson(res, 400, { error: 'bad request' }); }
      if (p === '/pair/commit') {
        try { peerPublicKey(b.pub); } catch { return sendJson(res, 400, { error: 'bad key' }); }
        if (idOf(Buffer.from(b.pub, 'base64')) !== b.id || b.id === me.id || !/^[0-9a-f]{64}$/.test(String(b.commit))) return sendJson(res, 400, { error: 'bad request' });
        for (const [k, v] of incoming) if (now() - v.t > PAIR_TTL) incoming.delete(k);
        if (incoming.size >= 5 && !incoming.has(b.id)) return sendJson(res, 429, { error: 'busy' });
        const nonce = crypto.randomBytes(32);
        incoming.set(b.id, { id: b.id, name: cleanName(b.name), pub: b.pub, port: Number(b.port) || DEFAULT_PORT, commit: b.commit, nonce, addr: addrOf(req), t: now(), code: null });
        return sendJson(res, 200, { id: me.id, name, pub: me.pub, nonce: nonce.toString('base64') });
      }
      const r = incoming.get(String(b.id));
      if (!r || r.code) return sendJson(res, 400, { error: 'no request' });
      const nI = Buffer.from(String(b.nonce || ''), 'base64');
      if (nI.length !== 32 || sha256(Buffer.concat([Buffer.from(r.pub, 'base64'), nI])).toString('hex') !== r.commit) { incoming.delete(r.id); return sendJson(res, 400, { error: 'commitment mismatch' }); }
      r.code = pairCode(me.pub, r.pub, r.nonce, nI);
      log(`sync: pairing request from ${r.name} (${r.addr})`);
      if (opts.onPairRequest) try { opts.onPairRequest({ name: r.name, code: r.code }); } catch {}
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'not found' });
  }

  // ── client side ──
  function request(addr, prt, method, p, body, headers = {}, max = MAX_REPLY, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: addr, port: prt, method, path: p, headers: { 'Content-Type': 'application/octet-stream', ...headers }, timeout }, res => {
        const parts = []; let n = 0;
        res.on('data', c => { n += c.length; if (n > max) { req.destroy(new Error('reply too large')); } else parts.push(c); });
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts) }));
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('timed out')));
      req.on('error', reject);
      req.end(body);
    });
  }
  const jsonReq = async (addr, prt, method, p, body) => {
    const r = await request(addr, prt, method, p, body ? Buffer.from(JSON.stringify(body)) : undefined, { 'Content-Type': 'application/json' }, 1 << 20, 8000);
    let j = {}; try { j = JSON.parse(r.body.toString('utf8')); } catch {}
    if (r.status !== 200) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  };
  async function rpc(peerId, head, timeout = 20000) {
    const pr = peers[peerId], key = keyFor(peerId);
    if (!pr || !key || !pr.addr) throw new Error('no address');
    const n = crypto.randomBytes(16).toString('hex');
    const r = await request(pr.addr, pr.port || DEFAULT_PORT, 'POST', '/rpc', seal(key, `req|${me.id}|${peerId}`, { ...head, ts: now(), n }), { 'X-From': me.id }, MAX_REPLY, timeout);
    if (r.status === 403) { const e = new Error('not-paired'); e.code = 'not-paired'; throw e; }
    if (r.status !== 200) { let j = {}; try { j = JSON.parse(r.body.toString('utf8')); } catch {} throw new Error(j.error || `HTTP ${r.status}`); }
    const out = unseal(key, `res|${peerId}|${me.id}|${n}`, r.body);
    if (!out.head.ok) throw new Error(out.head.error || 'failed');
    return out;
  }

  // Pairing, started on this computer: commit, read the other side's nonce, reveal; both show a code.
  async function pair(addr, prt) {
    prt = Number(prt) || DEFAULT_PORT;
    const hello = await jsonReq(addr, prt, 'GET', '/hello');
    if (hello.c !== PROTO || !ID_RE.test(String(hello.id))) throw new Error('not a conductor device');
    if (hello.id === me.id) throw new Error('that is this computer');
    const nI = crypto.randomBytes(32);
    const commit = sha256(Buffer.concat([me.pubDer, nI])).toString('hex');
    const r = await jsonReq(addr, prt, 'POST', '/pair/commit', { id: me.id, name, pub: me.pub, port, commit });
    peerPublicKey(r.pub);
    if (idOf(Buffer.from(r.pub, 'base64')) !== r.id || r.id !== hello.id) throw new Error('the device answered with another key');
    const nR = Buffer.from(String(r.nonce || ''), 'base64');
    if (nR.length !== 32) throw new Error('bad reply');
    await jsonReq(addr, prt, 'POST', '/pair/reveal', { id: me.id, nonce: nI.toString('base64') });
    const code = pairCode(r.pub, me.pub, nR, nI);
    outgoing.set(r.id, { id: r.id, name: cleanName(r.name), pub: r.pub, addr, port: prt, code, t: now() });
    return { id: r.id, name: cleanName(r.name), code };
  }
  function trust(x) {
    peers[x.id] = { name: x.name, pub: x.pub, addr: x.addr, port: x.port || DEFAULT_PORT, pairedAt: now() };
    keys.delete(x.id);
    savePeers();
    kick(x.id);
  }
  function confirm(id) { const o = outgoing.get(id); if (!o || now() - o.t > PAIR_TTL) throw new Error('pairing expired, start again'); outgoing.delete(id); trust(o); }
  function accept(id) { const r = incoming.get(id); if (!r || !r.code || now() - r.t > PAIR_TTL) throw new Error('request expired'); incoming.delete(id); trust(r); }
  function reject(id) { incoming.delete(id); outgoing.delete(id); }
  async function unpair(id) {
    if (peers[id]) { try { await rpc(id, { op: 'bye' }); } catch {} }
    delete peers[id]; keys.delete(id); live.delete(id); delete cursors[id]; cursorsDirty = true;
    savePeers(); saveCursors();
  }

  // ── pulling from a paired device ──
  const keyCache = new Map(); // local file → { size, keys, state }
  function knownKeys(file, root) {
    let c = keyCache.get(file);
    let size = 0; try { size = fs.statSync(file).size; } catch { return new Set(); }
    if (!c || c.root !== root || size < c.size) c = { size: 0, keys: new Set(), state: null, root };
    if (size > c.size) {
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(size - c.size);
        fs.readSync(fd, buf, 0, buf.length, c.size);
        const end = buf.lastIndexOf(10);
        if (end >= 0) {
          const keyOf = lineKeyer(root, home, c.state);
          for (const line of buf.subarray(0, end).toString('utf8').split('\n')) { if (!line) continue; try { c.keys.add(keyOf(JSON.parse(line))); } catch {} }
          c.state = keyOf.state();
          c.size += end + 1;
        }
      } finally { fs.closeSync(fd); }
    }
    keyCache.set(file, c);
    return c.keys;
  }
  function endsWithNewline(file) {
    let fd;
    try { fd = fs.openSync(file, 'r'); const s = fs.fstatSync(fd).size; if (!s) return true; const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, s - 1); return b[0] === 10; }
    catch { return true; } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  async function readAll(peerId, dirName, rel, from, onLines) {
    let off = from, carry = Buffer.alloc(0), size = Infinity, bytes = 0;
    while (off < size) {
      const { head, raw } = await rpc(peerId, { op: 'read', dir: dirName, rel, offset: off, max: CHUNK });
      size = head.size;
      if (!raw.length) break;
      off += raw.length; bytes += raw.length;
      if (!onLines) { carry = Buffer.concat([carry, raw]); continue; }
      const buf = carry.length ? Buffer.concat([carry, raw]) : raw;
      const nl = buf.lastIndexOf(10);
      if (nl < 0) { carry = buf; if (carry.length > MAX_LINE) throw new Error('line too long'); continue; }
      await onLines(buf.subarray(0, nl + 1), off - (buf.length - nl - 1));
      carry = Buffer.from(buf.subarray(nl + 1));
    }
    return { data: carry, end: off - (onLines ? carry.length : 0), size, bytes };
  }

  // One pull per device at a time. Asking while one runs queues one more after it (shared by every
  // asker meanwhile): the running pull may have read the other side's file list before the change
  // the asker wants to see.
  function pull(peerId) {
    const st = live.get(peerId) || {};
    live.set(peerId, st);
    if (!st.running) {
      st.running = pullOnce(peerId, st).finally(() => { st.running = null; });
      return st.running;
    }
    if (!st.queued) st.queued = st.running.catch(() => {}).then(() => { st.queued = null; return pull(peerId); });
    return st.queued;
  }
  async function pullOnce(peerId, st) {
    st.busy = true;
    const stats = { files: 0, lines: 0, bytes: 0 };
    try {
      const { head } = await rpc(peerId, { op: 'manifest' });
      const m = head.manifest;
      st.manifest = m; st.waiting = false; st.lastError = '';
      if (peers[peerId] && m.device && m.device.name && peers[peerId].name !== cleanName(m.device.name)) { peers[peerId].name = cleanName(m.device.name); savePeers(); }
      let cat = await catalog();
      const cur = cursors[peerId] || (cursors[peerId] = {});
      for (const rp of m.projects || []) {
        if (!localFor(cat, rp.key) && await autoLink(rp, m.device.home, cat)) cat = await catalog();
        const local = localFor(cat, rp.key);
        if (!local) continue;
        const localDir = path.join(projectsDir, local.dir);
        const toLocal = pathMapper([[rp.root, local.root], [m.device.home, home]]);
        for (const f0 of rp.files || []) {
          const kind = kindOf(f0 && f0.rel);
          if (!kind) continue;
          const f = { rel: f0.rel, kind, size: Number(f0.size) || 0, mtime: Number(f0.mtime) || 0 };
          try {
            const ck = `${rp.dir}/${f.rel}`;
            const c = cur[ck];
            if (c && c.size === f.size && c.mtime === f.mtime) continue;
            const target = path.join(localDir, ...f.rel.split('/'));
            if (f.kind === 'log') {
              // a session Claude Code is writing right now waits for the next round
            let tst = null; try { tst = fs.statSync(target); } catch {}
            if (tst && (now() - tst.mtimeMs < quietMs || !endsWithNewline(target))) continue;
              const resume = c && f.size >= c.off && c.root === local.root;
              // the other computer's lines are keyed in its file's order, with this computer's paths
              const keyOf = lineKeyer(local.root, home, resume ? c.ctx : null);
              let added = 0;
              const r = await readAll(peerId, rp.dir, f.rel, resume ? c.off : 0, async (buf, end) => {
                const known = knownKeys(target, local.root);
                const fresh = [];
                for (const line of buf.toString('utf8').split('\n')) {
                  if (!line) continue;
                  let o; try { o = JSON.parse(line); } catch { continue; }
                  o = toLocal(o);
                  const k = keyOf(o);
                  if (known.has(k)) continue;
                  known.add(k); fresh.push(JSON.stringify(o));
                }
                if (fresh.length) {
                  fs.mkdirSync(path.dirname(target), { recursive: true });
                  fs.appendFileSync(target, fresh.join('\n') + '\n');
                  added += fresh.length;
                }
                cur[ck] = { off: end, size: -1, mtime: -1, root: local.root, ctx: keyOf.state() }; cursorsDirty = true;
              });
              stats.bytes += r.bytes;
              const done = r.end >= f.size;
              cur[ck] = { off: r.end, size: done ? f.size : -1, mtime: done ? f.mtime : -1, root: local.root, ctx: keyOf.state(), t: now() }; cursorsDirty = true;
              if (added) { stats.files++; stats.lines += added; }
            } else {
              let lst = null; try { lst = fs.statSync(target); } catch {}
              const want = f.kind === 'once' ? !lst : !lst || f.mtime > lst.mtimeMs + 1000;
              if (want) {
                const r = await readAll(peerId, rp.dir, f.rel, 0, null);
                fs.mkdirSync(path.dirname(target), { recursive: true });
                const tmp = `${target}.sync-${process.pid}.tmp`;
                fs.writeFileSync(tmp, r.data);
                fs.renameSync(tmp, target);
                if (f.kind === 'lww') { const t = new Date(f.mtime); fs.utimesSync(target, t, t); }
                stats.files++; stats.bytes += r.bytes;
              }
              cur[ck] = { off: f.size, size: f.size, mtime: f.mtime, t: now() }; cursorsDirty = true;
            }
          } catch (e) {
            // one file that cannot be written now (open elsewhere on Windows, disk full…) does not stop the rest
            if (e.code === 'not-paired' || /timed out|ECONN|EHOST|ENET/.test(String(e.message || e.code))) throw e;
            stats.failed = (stats.failed || 0) + 1;
            stats.error = `${f.rel}: ${e.code || e.message || e}`;
          }
        }
      }
      st.lastOk = now();
      st.lastError = stats.failed ? `${stats.failed} file(s) not written, e.g. ${stats.error}` : '';
      if (stats.files) { st.pulled = { ...stats, t: now() }; log(`sync: ${peers[peerId] ? peers[peerId].name : peerId}: ${stats.files} files, ${stats.lines} lines`); }
    } catch (e) {
      if (e.code === 'not-paired') { st.waiting = true; st.lastError = ''; } else st.lastError = String(e.message || e);
    } finally {
      st.busy = false;
      st.lastTry = now();
      saveCursors();
    }
  }
  function kick(id) { if (started && peers[id]) setTimeout(() => pull(id).catch(() => {}), 50); }

  // ── discovery ──
  function broadcastAddrs() {
    const out = new Set(['255.255.255.255']);
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family !== 'IPv4' && a.family !== 4) continue;
        if (a.internal || !a.netmask) continue;
        const ip = a.address.split('.').map(Number), mask = a.netmask.split('.').map(Number);
        out.add(ip.map((x, i) => (x | (~mask[i] & 255)) & 255).join('.'));
      }
    }
    return [...out];
  }
  function localAddrs() {
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push(a.address);
    return out;
  }
  function beacon() {
    if (!sock) return;
    const msg = Buffer.from(JSON.stringify({ c: PROTO, v: PROTO_V, id: me.id, name, port }));
    for (const a of broadcastAddrs()) sock.send(msg, beaconPort, a, () => {});
  }
  function onBeacon(buf, rinfo) {
    let b; try { b = JSON.parse(buf.toString('utf8')); } catch { return; }
    if (!b || b.c !== PROTO || !ID_RE.test(String(b.id)) || b.id === me.id) return;
    const was = discovered.get(b.id);
    discovered.set(b.id, { id: b.id, name: cleanName(b.name), addr: rinfo.address, port: Number(b.port) || DEFAULT_PORT, seen: now() });
    const pr = peers[b.id];
    if (pr && (pr.addr !== rinfo.address || pr.port !== (Number(b.port) || DEFAULT_PORT))) { pr.addr = rinfo.address; pr.port = Number(b.port) || DEFAULT_PORT; savePeers(); }
    if (pr && (!was || now() - was.seen > ONLINE_MS)) kick(b.id);
  }

  function start() {
    if (started) return Promise.resolve();
    started = true;
    return new Promise((resolve, reject) => {
      server = http.createServer((req, res) => { handle(req, res).catch(() => { try { sendJson(res, 500, { error: 'failed' }); } catch {} }); });
      server.requestTimeout = 60000;
      server.on('error', e => { started = false; reject(e); });
      server.listen(port, opts.bind || '0.0.0.0', () => {
        if (opts.discovery !== false) {
          sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
          sock.on('error', e => { log(`sync: discovery off (${e.code || e.message})`); try { sock.close(); } catch {} sock = null; });
          sock.on('message', onBeacon);
          sock.bind(beaconPort, () => { try { sock.setBroadcast(true); } catch {} beacon(); });
          timers.push(setInterval(beacon, BEACON_MS));
        }
        timers.push(setInterval(() => {
          for (const id of Object.keys(peers)) pull(id).catch(() => {});
          for (const [k, t] of seenNonces) if (now() - t > 2 * SKEW_MS) seenNonces.delete(k);
        }, opts.pullMs || PULL_MS));
        for (const t of timers) t.unref && t.unref();
        for (const id of Object.keys(peers)) kick(id);
        log(`sync: listening on port ${port} as ${name} (${me.id})`);
        resolve();
      });
    });
  }
  function stop() {
    started = false;
    for (const t of timers) clearInterval(t);
    timers = [];
    if (sock) { try { sock.close(); } catch {} sock = null; }
    if (server) { const s = server; server = null; return new Promise(r => { s.close(() => r()); s.closeAllConnections && s.closeAllConnections(); }); }
    return Promise.resolve();
  }
  // A remote-access request to a paired computer (by id or name), for the dashboard API.
  async function call(device, head) {
    const id = peers[device] ? device : Object.keys(peers).find(k => peers[k].name.toLowerCase() === String(device || '').toLowerCase());
    if (!id) throw new Error(`no paired computer called "${device}"; paired: ${Object.values(peers).map(p => p.name).join(', ') || 'none'}`);
    if (!String(head.op || '').startsWith('r_')) throw new Error('bad op');
    try { return await rpc(id, head, 45000); }
    catch (e) { if (e.code === 'not-paired') throw new Error(`${peers[id].name} has not accepted the pairing (or unpaired this computer)`); throw e; }
  }
  // Every online paired computer's portfolio (lib/projects.js), by name.
  async function portfolios() {
    const out = {};
    await Promise.all(Object.keys(peers).map(async id => {
      try { const r = await rpc(id, { op: 'portfolio' }, 15000); if (r.head && r.head.portfolio) out[peers[id].name] = r.head.portfolio; } catch {}
    }));
    return out;
  }
  async function syncNow() { await Promise.all(Object.keys(peers).map(id => pull(id).catch(() => {}))); }

  // Title of a session from its local transcript (Claude Code's ai-title line, else the first prompt).
  function titleOf(file) {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size, len = Math.min(size, 512 << 10);
      const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const m = lines[i].includes('"type":"ai-title"') ? lines[i].match(/"aiTitle":"((?:[^"\\]|\\.)*)"/) : null;
        if (m) { try { return JSON.parse(`"${m[1]}"`); } catch {} }
      }
      // no title line: the first thing the user typed
      const head = Buffer.alloc(Math.min(size, 256 << 10)); fs.readSync(fd, head, 0, head.length, 0);
      for (const line of head.toString('utf8').split('\n')) {
        if (!line.includes('"type":"user"')) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        const c = o.message && o.message.content;
        const text = typeof c === 'string' ? c : Array.isArray(c) ? (c.find(x => x && x.type === 'text') || {}).text : '';
        if (text && !/^\s*</.test(text)) return text.replace(/\s+/g, ' ').trim().slice(0, 120);
      }
    } catch {} finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
    return '';
  }
  async function status() {
    const cat = await catalog().catch(() => []);
    const peerList = Object.entries(peers).map(([id, pr]) => {
      const st = live.get(id) || {};
      const d = discovered.get(id);
      const m = st.manifest;
      const cur = cursors[id] || {};
      const projects = [], sessions = [];
      for (const rp of (m && m.projects) || []) {
        const local = localFor(cat, rp.key);
        const logs = (rp.files || []).filter(f => f.kind === 'log' && !f.rel.includes('/'));
        projects.push({ key: rp.key, label: rp.label, remoteRoot: rp.root, localRoot: local ? local.root : null, remoteGit: rp.git, localGit: local ? local.git : null, sessions: logs.length, last: Math.max(0, ...logs.map(f => f.mtime)) });
        if (!local) continue;
        for (const f of logs) {
          const c = cur[`${rp.dir}/${f.rel}`];
          sessions.push({ id: f.rel.slice(0, -6), project: rp.label, localRoot: local.root, mtime: f.mtime, synced: !!(c && c.size === f.size), file: path.join(projectsDir, local.dir, f.rel) });
        }
      }
      projects.sort((a, b) => (!!b.localRoot - !!a.localRoot) || b.last - a.last);
      sessions.sort((a, b) => b.mtime - a.mtime);
      return {
        id, name: pr.name, addr: pr.addr, port: pr.port, pairedAt: pr.pairedAt, platform: m && m.device ? m.device.platform : '', remote: m && m.device ? m.device.remote || 'off' : '',
        online: !!((d && now() - d.seen < ONLINE_MS) || (st.lastOk && now() - st.lastOk < PULL_MS * 2.5)),
        lastOk: st.lastOk || 0, lastTry: st.lastTry || 0, lastError: st.lastError || '', waiting: !!st.waiting, pulled: st.pulled || null,
        projects, sessions: sessions.slice(0, 12).map(s => ({ ...s, title: titleOf(s.file), file: undefined })),
      };
    });
    return {
      on: started, id: me.id, name, port, addrs: localAddrs(), days,
      peers: peerList,
      nearby: [...discovered.values()].filter(d => !peers[d.id] && now() - d.seen < ONLINE_MS).map(({ id, name: n, addr, port: p }) => ({ id, name: n, addr, port: p })),
      requests: [...incoming.values()].filter(r => r.code && now() - r.t < PAIR_TTL).map(({ id, name: n, addr, code }) => ({ id, name: n, addr, code })),
      outgoing: [...outgoing.values()].filter(o => now() - o.t < PAIR_TTL).map(({ id, name: n, addr, code }) => ({ id, name: n, addr, code })),
      projects: cat.length,
    };
  }

  return { id: me.id, name, port, start, stop, status, pair, confirm, accept, reject, unpair, link, call, syncNow, pull, manifest, catalog, portfolios, get started() { return started; } };
}

module.exports = { createSync, pathMapper, lineKeyer, normRemote, projectDirName, pairCode, shareable, validRel, kindOf, cleanName, defaultName, DEFAULT_PORT };
