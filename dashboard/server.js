#!/usr/bin/env node
// Conductor dashboard: localhost-only, no dependencies. Nothing it reads leaves this machine.
//  • Claude usage: incremental index over ~/.claude/projects/**/*.jsonl (lib/usage.js), priced at
//    Anthropic API list rates (lib/pricing.js) — an API-equivalent figure, not a subscription bill.
//  • Workers: the registry in ../lib (built-in CLIs, custom CLIs, OpenAI-compatible endpoints).
//  • Tasks: ~/.claude/conductor/runs.jsonl, appended by `delegate` and `gen-image`.
//  • Settings: ~/.config/conductor/{conductor.env, workers.json, endpoints.json, pricing.json}.
//  • Hosts: install Conductor into Claude Code / Codex. Office: Pixel Agents via `conductor-panel office`.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');
const { PRICING_DEFAULT, loadPricing } = require('./lib/pricing');
const { UsageIndex } = require('./lib/usage');
const { ModelUsage } = require('./lib/models');
const cfg = require('./lib/config');
const { listModels } = require('./lib/local');
const S = require('../lib/settings');
const ACC = require('../lib/accounts');
const SYNC = require('../lib/sync');
const PF = require('../lib/projects');
const ASO = require('./lib/aso');
const CN = require('../lib/integrations');
const { createRemoteHost } = require('../lib/remotehost');
const accounts = () => ACC.createManager({ env: { ...S.general(), ...process.env } });

const HOME = os.homedir();
const STATE = S.P.state;
const PROJECTS = process.env.CONDUCTOR_PROJECTS_DIR || path.join(HOME, '.claude', 'projects');
const CONF = S.P.conf;
const PRICING_FILE = path.join(CONF, 'pricing.json');
const ASO_SETTINGS_FILE = path.join(CONF, 'aso.json');
const USAGE_TSV = path.join(STATE, 'usage.tsv');
const ROOT = path.resolve(__dirname, '..');
const PANEL_BIN = path.join(ROOT, 'bin', 'conductor-panel');
const PORT = Number(process.env.CONDUCTOR_PANEL_PORT || 4747);
const OFFICE_PORT = Number(process.env.CONDUCTOR_OFFICE_PORT || 4748);
const HOST = '127.0.0.1';
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch { return '?'; } })();
const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/app.css': 'app.css', '/i18n.js': 'i18n.js', '/logos.js': 'logos.js', '/modelnames.js': '../lib/modelnames.js' };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(CONF, { recursive: true });
const usage = new UsageIndex({ projectsDir: PROJECTS, indexFile: path.join(STATE, 'usage-index.json'), home: HOME });

// ───────────── helpers ─────────────
const BIN = require('../lib/bin');
// Built per call: a CLI installed after the dashboard started (new folder on the PATH, which Windows
// keeps in the registry) is found within a minute, or at once with Re-check.
const envNow = () => BIN.withPath(process.env, BIN.extraDirs(HOME));
function sh(cmd, args, timeout = 4000) {
  const ENV = envNow();
  const c = BIN.command(cmd, args, ENV);
  return new Promise(res => execFile(c.file, c.args, { ...c.options, timeout, env: ENV, maxBuffer: 4e6 }, (err, stdout, stderr) => res({ ok: !err, stdout: String(stdout || ''), out: String(stdout || '') + String(stderr || '') })));
}
const which = cmd => BIN.which(cmd, envNow());

// ───────────── runs ─────────────
let runsCache = { sig: '', runs: [] };
function readRuns() {
  const mtime = f => { try { const st = fs.statSync(f); return `${st.mtimeMs}:${st.size}`; } catch { return '-'; } };
  const sig = `${mtime(S.P.runs)}|${mtime(USAGE_TSV)}`;
  if (sig === runsCache.sig) return runsCache.runs;
  const runs = [];
  try {
    for (const line of fs.readFileSync(S.P.runs, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line); if (r && r.worker && r.t) runs.push(r); } catch {}
    }
  } catch {}
  const firstT = runs.reduce((a, r) => Math.min(a, r.t), Infinity);
  try { // runs recorded before runs.jsonl existed (no task text)
    for (const line of fs.readFileSync(USAGE_TSV, 'utf8').split('\n')) {
      const [ts, worker, model, write, secs, rc] = line.split('\t');
      if (!ts || !worker) continue;
      const t = new Date(ts.replace('_', 'T')).getTime() / 1000;
      if (!(t < firstT - 1)) continue;
      runs.push({ id: `legacy-${ts}-${worker}`, t, worker, model, write: +write, secs: +secs, rc: +rc, legacy: true, task: '', report: '' });
    }
  } catch {}
  runs.sort((a, b) => b.t - a.t);
  runsCache = { sig, runs };
  return runs;
}
// Runs in flight, from the markers `delegate` keeps while a worker runs. A marker whose process is gone is stale.
function readActive() {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(S.P.running); } catch { return out; }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(S.P.running, name);
    try {
      const r = JSON.parse(fs.readFileSync(file, 'utf8'));
      process.kill(r.pid, 0);
      out.push({ ...r, running: true, secs: Date.now() / 1000 - r.t });
    } catch (e) { if (e.code !== 'EPERM') { try { fs.unlinkSync(file); } catch {} } }
  }
  return out.sort((a, b) => b.t - a.t);
}

const models = new ModelUsage({ usage, readRuns, codexHome: process.env.CODEX_HOME || path.join(HOME, '.codex'), logsDir: S.P.logs, home: HOME });

// ───────────── account bridge (lib/connectors.js) ─────────────
// What the account bridge exposes right now, for the Accounts page. Discovery talks to the
// claude.ai connector API and may start a short-lived browser bridge, so it is cached here and
// only redone on request (refresh=1 also re-checks the browsers instead of trusting the cache).
let bridgeState = { at: 0, data: null, running: null };
let lastUsageRefresh = 0;
async function bridgeStatus(refresh) {
  if (bridgeState.running) return bridgeState.running;
  if (!refresh && bridgeState.data && Date.now() - bridgeState.at < 10 * 60e3) return bridgeState.data;
  bridgeState.running = (async () => {
    const env = { ...S.general(), ...process.env };
    if (env.CONDUCTOR_ACCOUNT_CONNECTORS === '0') return { off: true, connectors: [], browsers: [], errors: [], chromeOff: env.CONDUCTOR_ACCOUNT_CHROME === '0' };
    const C = require('../lib/connectors');
    const cacheFile = path.join(STATE, 'accounts-bridge-cache.json');
    if (refresh) { try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); c.chrome = {}; fs.writeFileSync(cacheFile, JSON.stringify(c), { mode: 0o600 }); } catch {} }
    const bridge = C.createBridge({ env, manager: accounts(), cacheFile });
    try {
      await bridge.discover();
      const sum = bridge.summary();
      const tools = bridge.list();
      return { off: false, chromeOff: env.CONDUCTOR_ACCOUNT_CHROME === '0', active: sum.active || '', connectors: sum.connectors || [], browsers: sum.browsers || [], errors: sum.errors || [], tools: tools.length, at: Date.now() };
    } finally { bridge.close(); }
  })();
  try { const d = await bridgeState.running; bridgeState = { at: Date.now(), data: d, running: null }; return d; }
  catch (e) { bridgeState.running = null; return { off: false, connectors: [], browsers: [], errors: [String(e && e.message || e)], at: Date.now() }; }
}

// ───────────── workers ─────────────
const versionCache = new Map();
async function cliVersion(cli) {
  const c = versionCache.get(cli);
  if (c && Date.now() - c.at < 10 * 60000) return c.v;
  const r = await sh(cli, ['--version'], 6000);
  const line = r.out.split('\n').map(s => s.trim()).find(s => /\d+\.\d+/.test(s));
  const v = line ? line.slice(0, 60) : null;
  versionCache.set(cli, { at: Date.now(), v });
  return v;
}
async function workerInfo() {
  const eps = S.endpoints();
  return Promise.all(S.allWorkers().map(async w => {
    const kind = w.endpoint ? 'endpoint' : w.custom ? 'custom' : 'builtin';
    const p = w.endpoint ? null : which(w.cli);
    const info = {
      id: w.id, label: w.label, kind, enabled: w.enabled, model: w.model, defaultModel: w.defaultModel || '', goodAt: w.goodAt, pool: w.pool,
      via: w.via, install: w.install || '', host: w.host || null, notes: w.notes || '', listsModels: !!(w.listModels || w.endpoint),
      available: w.endpoint ? !!w.url : !!p, path: p, version: p ? await cliVersion(w.cli) : null,
    };
    if (w.endpoint) {
      const e = eps.find(x => x.id === w.id) || {};
      Object.assign(info, { url: e.url, has_apiKey: !!e.apiKey, has_cfId: !!e.cfId, has_cfSecret: !!e.cfSecret });
    }
    return info;
  }));
}
const modelsCache = new Map();
async function workerModels(id) {
  const w = S.findWorker(id);
  if (!w) return { ok: false, code: 'unknown', models: [] };
  if (w.endpoint) return listModels(S.endpoints().find(e => e.id === w.id));
  const c = modelsCache.get(id);
  if (c && Date.now() - c.at < 30 * 60000) return c.data;
  let data = { ok: true, models: w.model ? [w.model] : [] };
  if (w.listModels && which(w.cli)) {
    const r = await sh(w.cli, w.listModels.args, 20000);
    const ids = w.listModels.parse ? w.listModels.parse(r.stdout) : [...new Set(r.stdout.split('\n').map(l => (l.match(w.listModels.re) || [])[1]).filter(Boolean))];
    // No ids parsed usually means the CLI is not signed in or could not reach its service: say so.
    const ok = r.ok && ids.length > 0;
    data = { ok, models: ids, code: ok ? 'ok' : (r.ok ? 'no_models' : 'http_error'), message: ok ? '' : (r.out.trim().slice(-300) || 'no output') };
  }
  modelsCache.set(id, { at: Date.now(), data });
  return data;
}

// ───────────── hosts (orchestrators) ─────────────
async function hostStatus() {
  const claudeCli = which('claude'), codexCli = which('codex');
  let claudePlugin = false, codexPlugin = false;
  try { claudePlugin = /conductor@/.test(fs.readFileSync(path.join(HOME, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')); } catch {}
  if (!claudePlugin) { try { claudePlugin = /"conductor@[^"]+":\s*true/.test(fs.readFileSync(path.join(HOME, '.claude', 'settings.json'), 'utf8')); } catch {} }
  try { codexPlugin = /plugins\."conductor@/.test(fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(HOME, '.codex'), 'config.toml'), 'utf8')); } catch {}
  const env = S.general();
  return {
    orchestrator: env.CONDUCTOR_ORCHESTRATOR || 'auto',
    hosts: [
      { id: 'claude', name: 'Claude Code', cli: !!claudeCli, installed: claudePlugin, worker: 'claude' },
      { id: 'codex', name: 'Codex', cli: !!codexCli, installed: codexPlugin, worker: 'codex' },
    ],
    root: ROOT,
  };
}
async function installHost(host) {
  if (host === 'claude') {
    const a = await sh('claude', ['plugin', 'marketplace', 'add', ROOT], 60000);
    const b = await sh('claude', ['plugin', 'install', 'conductor@conductor'], 60000);
    return { ok: b.ok, output: (a.out + b.out).trim().slice(-800) };
  }
  if (host === 'codex') {
    const a = await sh('codex', ['plugin', 'marketplace', 'add', ROOT], 60000);
    const b = await sh('codex', ['plugin', 'add', 'conductor@conductor'], 60000);
    return { ok: b.ok, output: (a.out + b.out).trim().slice(-800) };
  }
  return { ok: false, output: 'unknown host' };
}

// ───────────── setup checklist ─────────────
async function setupStatus() {
  const ws = await workerInfo();
  let hooks = false;
  try { hooks = fs.readFileSync(path.join(HOME, '.claude', 'settings.json'), 'utf8').includes('pixel-agents'); } catch {}
  const items = [
    { id: 'python3', ok: !!which('python3'), required: true },
    { id: 'curl', ok: !!which('curl'), required: true },
    { id: 'transcripts', ok: fs.existsSync(PROJECTS), required: true },
    { id: 'worker_any', ok: ws.some(w => w.enabled && w.available), required: true },
    { id: 'endpoint_any', ok: ws.some(w => w.kind === 'endpoint') },
    { id: 'pixel_agents', ok: !!which('pixel-agents'), hint: 'npm install -g pixel-agents' },
    { id: 'pixel_hooks', ok: hooks },
  ];
  return { items, complete: items.filter(i => i.required).every(i => i.ok) };
}

// ───────────── settings ─────────────
function getSettings() {
  const c = cfg.readEnv(S.P.env);
  let over = {};
  try { over = JSON.parse(fs.readFileSync(PRICING_FILE, 'utf8')) || {}; } catch {}
  return {
    conductor: Object.fromEntries(Object.keys(cfg.CONDUCTOR_KEYS).map(k => [k, c[k] ?? ''])),
    pricing: { defaults: PRICING_DEFAULT, overrides: over },
    aso: readAsoSettings(),
    paths: { state: STATE, config: CONF, projects: PROJECTS, plugin: ROOT },
    version: VERSION,
  };
}
function readAsoSettings() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(ASO_SETTINGS_FILE, 'utf8')) || {}; } catch {}
  return {
    statusPath: process.env.CONDUCTOR_ASO_STATUS_PATH || (typeof saved.statusPath === 'string' && saved.statusPath.trim() ? saved.statusPath : ASO.DEFAULT_PATH),
    dailyEnabled: typeof saved.dailyEnabled === 'boolean' ? saved.dailyEnabled : true,
    dailyTime: typeof saved.dailyTime === 'string' ? saved.dailyTime : '09:30',
    dailyCommand: typeof saved.dailyCommand === 'string' ? saved.dailyCommand : ASO.DEFAULT_COMMAND,
  };
}
function readAsoPath() {
  try { const v = JSON.parse(fs.readFileSync(ASO_SETTINGS_FILE, 'utf8')).statusPath; if (typeof v === 'string' && v.trim()) return v; } catch {}
  return ASO.DEFAULT_PATH;
}
function saveSettings(body) {
  let errors = [];
  if (body.conductor) errors = errors.concat(cfg.applyConductor(S.P.env, body.conductor));
  if (body.pricing && !errors.length) errors = errors.concat(cfg.applyPricing(PRICING_FILE, body.pricing));
  if (body.aso && !errors.length) {
    const old = readAsoSettings(), next = { ...old, ...body.aso };
    errors.push(...ASO.validateSettings(next));
    if (!errors.length) {
      next.statusPath = next.statusPath.trim(); next.dailyCommand = next.dailyCommand.trim();
      fs.writeFileSync(ASO_SETTINGS_FILE, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    }
  }
  return errors;
}

function asoRunInfo(dir) {
  return { ...ASO.readLock(dir), log_tail: ASO.logTail(dir) };
}
function startAsoRun() {
  const settings = readAsoSettings();
  const statusPath = ASO.expandPath(settings.statusPath || ASO.DEFAULT_PATH);
  const dir = path.dirname(statusPath);
  const state = asoRunInfo(dir);
  if (state.running) return { ok: true, running: true };
  const command = ASO.expandPath(settings.dailyCommand || ASO.DEFAULT_COMMAND);
  try { fs.accessSync(command, fs.constants.F_OK | fs.constants.X_OK); }
  catch { return { ok: false, error: 'command_missing', reason: `ASO daily command is missing or not executable: ${command}` }; }
  fs.mkdirSync(dir, { recursive: true });
  const logFd = fs.openSync(path.join(dir, 'daily.out.log'), 'a', 0o600);
  let child;
  try {
    child = spawn(command, [], { cwd: ASO.commandCwd(command), detached: true, stdio: ['ignore', logFd, logFd] });
    if (!child.pid) throw new Error('Could not start ASO daily command');
    const startedAt = new Date().toISOString();
    fs.writeFileSync(path.join(dir, 'daily.lock'), JSON.stringify({ pid: child.pid, started_at: startedAt }, null, 2) + '\n', { mode: 0o600 });
    // The scheduler's own record: a run that dies before writing daily-state.json is not retried until tomorrow.
    fs.writeFileSync(path.join(dir, 'daily-attempt.json'), JSON.stringify({ started_at: startedAt }) + '\n', { mode: 0o600 });
  } catch (e) {
    try { fs.closeSync(logFd); } catch {}
    return { ok: false, error: 'spawn_failed', reason: e.message };
  }
  try { fs.closeSync(logFd); } catch {}
  const lock = path.join(dir, 'daily.lock');
  child.once('error', () => { try { fs.unlinkSync(lock); } catch {} });
  child.once('exit', () => { try { fs.unlinkSync(lock); } catch {} });
  child.unref();
  return { ok: true, started: true };
}
function asoApi() {
  const file = ASO.expandPath(process.env.CONDUCTOR_ASO_STATUS_PATH || readAsoSettings().statusPath);
  const dir = path.dirname(file), data = ASO.readStatus(file), run = asoRunInfo(dir);
  data.run = run;
  try { data.daily = JSON.parse(fs.readFileSync(path.join(dir, 'daily-state.json'), 'utf8')); } catch {}
  return data;
}
function checkAsoSchedule() {
  const settings = readAsoSettings();
  if (!settings.dailyEnabled) return;
  const dir = path.dirname(ASO.expandPath(settings.statusPath || ASO.DEFAULT_PATH));
  let last = null;
  try { last = JSON.parse(fs.readFileSync(path.join(dir, 'daily-state.json'), 'utf8')).last_run_at || null; } catch {}
  try { const at = JSON.parse(fs.readFileSync(path.join(dir, 'daily-attempt.json'), 'utf8')).started_at; if (at && (!last || Date.parse(at) > Date.parse(last))) last = at; } catch {}
  if (ASO.isDue(new Date(), settings.dailyTime, last) && !ASO.readLock(dir).running) startAsoRun();
}
const asoTimer = setTimeout(() => { checkAsoSchedule(); const timer = setInterval(checkAsoSchedule, 10 * 60e3); timer.unref(); }, 2 * 60e3);
asoTimer.unref();

// ───────────── office (Pixel Agents) ─────────────
async function officeStatus() {
  let running = false;
  try { running = (await fetch(`http://127.0.0.1:${OFFICE_PORT}/api/health`, { signal: AbortSignal.timeout(800) })).ok; } catch {}
  let token = null;
  try { const s = JSON.parse(fs.readFileSync(path.join(HOME, '.pixel-agents', 'server.json'), 'utf8')); if (s.port === OFFICE_PORT) token = s.token; } catch {}
  let hooks = false;
  try { hooks = fs.readFileSync(path.join(HOME, '.claude', 'settings.json'), 'utf8').includes('pixel-agents'); } catch {}
  return {
    running, installed: !!which('pixel-agents'), port: OFFICE_PORT, url: `http://127.0.0.1:${OFFICE_PORT}/`,
    approveUrl: token ? `http://127.0.0.1:${OFFICE_PORT}/?token=${token}` : null, hooksInstalled: hooks,
  };
}

// ───────────── session sync with the user's other computers (lib/sync.js) ─────────────
// Off until switched on in the Devices page: it opens a port on the local network.
let sync = null, syncSig = '', syncError = '';
function syncConf() {
  const g = { ...S.general(), ...process.env };
  return { on: g.CONDUCTOR_SYNC === '1', name: g.CONDUCTOR_SYNC_NAME || '', port: Number(g.CONDUCTOR_SYNC_PORT) || SYNC.DEFAULT_PORT, days: Number(g.CONDUCTOR_SYNC_DAYS) || 14 };
}
// What paired computers may do on this one (CONDUCTOR_REMOTE: off, read, full); read at every request.
const remoteHost = createRemoteHost({
  home: HOME, version: VERSION, logFile: path.join(STATE, 'sync', 'remote.log'),
  level: () => ({ ...S.general(), ...process.env }).CONDUCTOR_REMOTE || 'off',
  workers: () => S.allWorkers().filter(w => !w.endpoint).map(w => ({ id: w.id, cli: w.cli, enabled: w.enabled })),
  projects: async () => (sync ? (await sync.catalog()).map(p => ({ root: p.root, key: p.key, git: p.git })) : []),
  dashboard: () => ({ version: VERSION, port: PORT, pid: process.pid, log: path.join(STATE, 'dashboard.log') }),
  onAction: r => ACC.notify(`${r.peer} ${r.op === 'r_claude' ? 'gave Claude Code a task' : r.op === 'r_write' ? 'wrote a file' : 'ran a command'} here: ${r.what}`),
});
// ───────────── the user's projects across their computers (lib/projects.js) ─────────────
const portfolio = PF.createPortfolio({ home: HOME, configDir: CONF, stateDir: STATE, projectsDir: PROJECTS, deviceName: () => (sync ? sync.name : SYNC.defaultName()),
  scanDirs: String(({ ...S.general(), ...process.env }).CONDUCTOR_PROJECT_DIRS || '').split(path.delimiter).map(x => x.trim()).filter(Boolean), log: m => console.log(m) });
setTimeout(() => portfolio.discover().catch(() => {}), 3000).unref();
let idleSync = null; // the catalog of this computer's projects, also when sync is off (nothing is opened)
const localCatalog = () => (sync || (idleSync = idleSync || SYNC.createSync({ projectsDir: PROJECTS, stateDir: STATE, discovery: false }))).catalog();
const summaryMode = () => ({ ...S.general(), ...process.env }).CONDUCTOR_PROJECT_SUMMARY || 'auto';
// What a paired computer gets: the cards, and every project on this computer (Claude Code's and
// Codex's folders, and those in the usual code folders), so it shows them too.
async function portfolioSnap() {
  const [cat, disk] = await Promise.all([localCatalog().catch(() => []), portfolio.discover().catch(() => [])]);
  const m = new Map();
  for (const p of disk) m.set(p.key, { key: p.key, label: p.label, root: p.root, last: p.mtime || 0, git: null });
  for (const p of cat) { const c = m.get(p.key); m.set(p.key, { key: p.key, label: p.label, root: p.root, last: Math.max(p.mtime || 0, c ? c.last : 0), git: p.git || null }); }
  return { ...portfolio.snapshot(), platform: process.platform, projects: [...m.values()] };
}
let pfBusy = { summaries: new Set(), refresh: new Set() };
async function projectList() {
  const [local, st] = await Promise.all([localCatalog().catch(() => []), sync ? sync.status().catch(() => null) : null]);
  const list = await portfolio.list({ local, peers: st ? st.peers : [], found: await portfolio.discover().catch(() => []) });
  const now = Date.now();
  // numbers older than 30 minutes are fetched again in the background, a few projects at a time
  for (const p of list.filter(p => (p.connections.length || /^git:github\.com\//.test(p.key)) && now - p.last < 90 * 86400e3)) {
    const ages = Object.values(p.results).map(r => r.at);
    const stale = !ages.length || now - Math.min(...ages) > 30 * 60e3 || p.connections.some(c => !p.results[c.id]);
    if (!stale || pfBusy.refresh.has(p.key) || pfBusy.refresh.size >= 4) continue;
    pfBusy.refresh.add(p.key);
    portfolio.refresh(p.key, { root: p.root }).catch(() => {}).finally(() => pfBusy.refresh.delete(p.key));
  }
  // summaries of projects worked on since their last one (at most two at a time, each at most every 2 hours)
  if (summaryMode() === 'auto') {
    for (const p of list.filter(p => p.dirs.length && p.last > now - 14 * 86400e3)) {
      const s = p.summary;
      if (s && (s.at > p.last - 60e3 || now - s.at < 2 * 3600e3)) continue;
      if (pfBusy.summaries.has(p.key) || pfBusy.summaries.size >= 2) continue;
      pfBusy.summaries.add(p.key);
      portfolio.summarize(p.key, p.dirs).catch(e => console.log(`conductor: summary of ${p.label}: ${e.message}`)).finally(() => pfBusy.summaries.delete(p.key));
    }
  }
  const aso = ASO.readStatus(ASO.expandPath(process.env.CONDUCTOR_ASO_STATUS_PATH || readAsoPath()));
  return list.map(p => ({ ...p, aso: aso.available ? ASO.matchApp(p, aso.apps) : null, busy: { summary: pfBusy.summaries.has(p.key), refresh: pfBusy.refresh.has(p.key) } }));
}
const findProject = async key => { const p = (await projectList()).find(x => x.key === key); if (!p) throw new Error('no such project'); return p; };
const pfCall = fn => async b => { try { return [200, { ok: true, ...((await fn(b || {})) || {}) }]; } catch (e) { return [400, { ok: false, error: String(e.message || e) }]; } };
// paired computers' projects: what they know is merged in every two minutes
setInterval(async () => {
  if (!sync) return;
  try { for (const [name, snap] of Object.entries(await sync.portfolios())) portfolio.merge(name, snap); } catch {}
}, 120e3).unref();

async function syncApply() {
  const c = syncConf(), sig = JSON.stringify(c);
  if (sig === syncSig) return;
  syncSig = sig;
  if (sync) { await sync.stop(); sync = null; }
  syncError = '';
  if (!c.on) return;
  const s = SYNC.createSync({
    projectsDir: PROJECTS, stateDir: STATE, name: c.name, port: c.port, days: c.days, log: m => console.log(m), remote: remoteHost, portfolio: portfolioSnap,
    onPairRequest: r => ACC.notify(`${r.name} wants to pair for session sync (code ${r.code}). Accept it on the dashboard's Devices page if ${r.name} shows the same code.`),
  });
  try { await s.start(); sync = s; } catch (e) { syncError = e.code === 'EADDRINUSE' ? `port ${c.port} is in use` : String(e.message || e); await s.stop().catch(() => {}); }
}
async function syncStatus() {
  const remote = { level: remoteHost.level(), recent: remoteHost.recent(20) };
  if (sync) return { ...(await sync.status()), error: '', remote };
  const c = syncConf();
  return { remote, on: false, name: c.name ? SYNC.cleanName(c.name) : SYNC.defaultName(), port: c.port, days: c.days, error: syncError, peers: [], nearby: [], requests: [], outgoing: [] };
}
const withSync = fn => async b => {
  if (!sync) return [400, { ok: false, error: 'sync is off' }];
  try { const r = await fn(b || {}); return [200, { ok: true, ...(r || {}), status: await sync.status() }]; } catch (e) { return [400, { ok: false, error: String(e.message || e) }]; }
};

// ───────────── http ─────────────
function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > 256 * 1024) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const POST = {
  '/api/aso/run': async () => {
    const result = startAsoRun();
    return [result.ok ? 200 : 400, result];
  },
  '/api/projects/save': pfCall(async b => ({ project: portfolio.setMeta(String(b.key || ''), b) })),
  '/api/projects/summary': pfCall(async b => { const p = await findProject(String(b.key || '')); pfBusy.summaries.add(p.key); try { return { summary: await portfolio.summarize(p.key, p.dirs) }; } finally { pfBusy.summaries.delete(p.key); } }),
  '/api/projects/refresh': pfCall(async b => { const p = await findProject(String(b.key || '')); return { results: await portfolio.refresh(p.key, { root: p.root }) }; }),
  '/api/projects/connection': pfCall(async b => {
    const key = String(b.key || ''), r = portfolio.saveConnection(key, b);
    if (r.errors) throw new Error(r.errors.join('; '));
    const p = await findProject(key);
    const results = await portfolio.refresh(key, { root: p.root });
    return { id: r.id, result: results[r.id] };
  }),
  '/api/projects/connection/delete': pfCall(async b => { portfolio.deleteConnection(String(b.key || ''), String(b.id || '')); }),
  '/api/projects/sync': pfCall(async () => { if (sync) for (const [name, snap] of Object.entries(await sync.portfolios())) portfolio.merge(name, snap); }),
  '/api/settings': async b => {
    const errors = saveSettings(b);
    if (b && b.conductor && Object.keys(b.conductor).some(k => /^CONDUCTOR_ACCOUNT_(CONNECTORS|CHROME)$/.test(k))) bridgeState.at = 0; // the Accounts page shows the new state
    if (!errors.length && b && b.conductor && Object.keys(b.conductor).some(k => k.startsWith('CONDUCTOR_SYNC'))) await syncApply();
    return [errors.length ? 400 : 200, { ok: !errors.length, errors, settings: getSettings() }];
  },
  '/api/workers/save': async b => {
    if (!S.findWorker(b.id)) return [400, { ok: false, errors: [{ field: 'id', code: 'unknown_field' }] }];
    const errors = S.saveWorker(S.findWorker(b.id).id, { enabled: b.enabled, model: b.model, goodAt: b.goodAt, pool: b.pool });
    return [errors.length ? 400 : 200, { ok: !errors.length, errors }];
  },
  '/api/endpoints/save': async b => { const errors = S.saveEndpoint(b); return [errors.length ? 400 : 200, { ok: !errors.length, errors }]; },
  '/api/endpoints/delete': async b => { S.deleteEndpoint(String(b.id || '')); return [200, { ok: true }]; },
  '/api/endpoints/test': async b => [200, await listModels(S.endpoints().find(e => e.id === b.id))],
  '/api/hosts/install': async b => [200, await installHost(String(b.host || ''))],
  '/api/office/start': async () => { const r = await sh(PANEL_BIN, ['office', 'start'], 30000); return [200, { ...(await officeStatus()), output: r.out.trim() }]; },
  '/api/office/stop': async () => { const r = await sh(PANEL_BIN, ['office', 'stop'], 30000); return [200, { ...(await officeStatus()), output: r.out.trim() }]; },
  '/api/sync/pair': withSync(async b => {
    let { addr, port } = b;
    if (b.id) { const n = (await sync.status()).nearby.find(x => x.id === b.id); if (!n) throw new Error('that computer is no longer on the network'); ({ addr, port } = n); }
    addr = String(addr || '').trim();
    if (!/^[\w.:-]{1,100}$/.test(addr)) throw new Error('give the other computer\'s IP address, e.g. 192.168.1.20');
    return { pairing: await sync.pair(addr, Number(port) || undefined) };
  }),
  '/api/sync/confirm': withSync(b => sync.confirm(String(b.id || ''))),
  '/api/sync/accept': withSync(b => sync.accept(String(b.id || ''))),
  '/api/sync/reject': withSync(b => sync.reject(String(b.id || ''))),
  '/api/sync/unpair': withSync(b => sync.unpair(String(b.id || ''))),
  '/api/sync/link': withSync(b => sync.link(b.key, b.root)),
  '/api/sync/now': withSync(() => sync.syncNow()),
  // remote access to a paired computer, for lib/remote.js (the devices MCP server)
  '/api/remote': async b => {
    if (!sync) return [400, { ok: false, error: 'sync is off on this computer: turn it on in the dashboard → Devices' }];
    const op = String(b.op || '');
    if (!/^r_(info|ls|read|write|exec|claude|job|stop)$/.test(op)) return [400, { ok: false, error: 'bad op' }];
    remoteCalls++;
    try {
      const { head, raw } = await sync.call(String(b.device || ''), { ...(b.args || {}), op });
      return [200, { ...head, text: raw && raw.length ? raw.toString('utf8') : undefined }];
    } catch (e) { return [200, { ok: false, error: String(e.message || e) }]; } finally { remoteCalls--; }
  },
  '/api/remote/devices': async () => [200, { ok: true, on: !!sync, devices: sync ? (await sync.status()).peers.map(p => ({ name: p.name, platform: p.platform, online: p.online, allows: p.remote || 'unknown', waiting: p.waiting })) : [] }],
  // `conductor-panel start` asks an outdated dashboard to quit this way where it cannot signal it (Windows)
  '/api/quit': async () => { setTimeout(() => process.exit(0), 150); return [200, { ok: true }]; },
  '/api/workers/recheck': async () => { BIN.forget(); versionCache.clear(); modelsCache.clear(); return [200, { ok: true, workers: await workerInfo() }]; },
  // Pull the latest Conductor into Claude Code (and Codex when it has the plugin), then move to it.
  '/api/update': async () => {
    if (!which('claude')) return [200, { ok: false, error: 'claude CLI not found' }];
    let out = '';
    const run = async (cmd, args) => { const r = await sh(cmd, args, 180000); out += `$ ${cmd} ${args.join(' ')}\n${r.out.trim()}\n`; return r.ok; };
    if (!(await run('claude', ['plugin', 'marketplace', 'update', 'conductor'])) || !(await run('claude', ['plugin', 'update', 'conductor@conductor']))) return [200, { ok: false, error: 'update failed', out }];
    const next = newerInstall();
    const codex = (await hostStatus()).hosts.find(x => x.id === 'codex');
    if (codex.cli && codex.installed) {
      // Codex reads the plugin from its marketplace: a git one is refreshed; a local one that is
      // one of Claude Code's version folders (how the dashboard installs it) moves to the new folder.
      let src = '', type = '';
      try { const m = fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(HOME, '.codex'), 'config.toml'), 'utf8').match(/\[marketplaces\.conductor\]([^[]*)/); if (m) { type = (m[1].match(/source_type\s*=\s*"([^"]*)"/) || [])[1] || ''; src = (m[1].match(/source\s*=\s*"([^"]*)"/) || [])[1] || ''; } } catch {}
      if (type === 'git') await run('codex', ['plugin', 'marketplace', 'upgrade', 'conductor']);
      else if (next && /[\\/]\d+\.\d+\.\d+[\\/]?$/.test(src)) { await run('codex', ['plugin', 'marketplace', 'remove', 'conductor']); await run('codex', ['plugin', 'marketplace', 'add', next]); }
      await run('codex', ['plugin', 'add', 'conductor@conductor']);
    }
    if (next) setTimeout(() => handOver(next), 500);
    return [200, { ok: true, out, next: next ? path.basename(next) : null, version: VERSION }];
  },
  '/api/rescan': async () => { usage.scan(); versionCache.clear(); modelsCache.clear(); return [200, { ok: true }]; },
  '/api/accounts/use': async b => {
    const name = String(b.name || '');
    if (!ACC.NAME_RE.test(name)) return [400, { ok: false, error: 'bad name' }];
    try { await accounts().use(name, 'dashboard'); bridgeState.at = 0; return [200, { ok: true, ...(await accounts().status()) }]; }
    catch (e) { return [400, { ok: false, error: e.message }]; }
  },
  '/api/accounts/primary': async b => {
    const name = String(b.name || '');
    if (!ACC.NAME_RE.test(name)) return [400, { ok: false, error: 'bad name' }];
    try { accounts().setPrimary(name); return [200, { ok: true, ...(await accounts().status()) }]; }
    catch (e) { return [400, { ok: false, error: e.message }]; }
  },
};

const server = http.createServer(async (req, res) => {
  // DNS-rebinding guard: only requests addressed to this machine by name.
  const host = (req.headers.host || '').toLowerCase();
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) { res.writeHead(403); return res.end('forbidden'); }
  const url = new URL(req.url, `http://${host}`);
  const p = url.pathname;
  try {
    if (req.method === 'POST') {
      // CSRF guard: same-origin fetch with a custom header (cross-site requests can't add it without CORS).
      const origin = req.headers.origin;
      if (req.headers['x-conductor'] !== '1' || (origin && origin !== `http://${host}`)) return json(res, 403, { error: 'forbidden' });
      if (!POST[p]) return json(res, 404, { error: 'not found' });
      const [code, body] = await POST[p](await readBody(req));
      return json(res, code, body);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (STATIC[p]) {
      const file = path.join(__dirname, STATIC[p]);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(file).pipe(res);
    }
    if (p === '/api/health') return json(res, 200, { ok: true, pid: process.pid, version: VERSION });
    if (p === '/api/live') { const last = readRuns().find(r => !r.legacy); return json(res, 200, { active: readActive(), lastId: last ? last.id : '', lastT: last ? last.t : 0, version: VERSION }); }
    if (p === '/api/usage') {
      if (Date.now() - usage.progress.lastScan > 30000) usage.scan();
      const days = Math.max(0, Math.min(3650, Number(url.searchParams.get('days') ?? 30) || 0));
      return json(res, 200, usage.report(days, url.searchParams.get('project') || '', loadPricing(PRICING_FILE)));
    }
    if (p === '/api/models') {
      if (Date.now() - usage.progress.lastScan > 30000) usage.scan();
      const days = Math.max(0, Math.min(3650, Number(url.searchParams.get('days') ?? 30) || 0));
      return json(res, 200, models.report(days, url.searchParams.get('project') || '', loadPricing(PRICING_FILE)));
    }
    if (p === '/api/modelorder') return json(res, 200, { order: models.order() });
    if (p === '/api/sync') return json(res, 200, await syncStatus());
    if (p === '/api/projects') return json(res, 200, { projects: await projectList(), connectors: CN.catalog(), kinds: PF.KINDS, stages: PF.STAGES, device: sync ? sync.name : SYNC.defaultName(), summaryMode: summaryMode(), sync: !!sync });
    if (p === '/api/aso') return json(res, 200, asoApi());
    if (p === '/api/bridge') return json(res, 200, await bridgeStatus(url.searchParams.get('refresh') === '1'));
    if (p === '/api/runs') {
      const runs = readRuns();
      return json(res, 200, { runs: runs.slice(0, Math.min(20000, Number(url.searchParams.get('limit') || 2000))), total: runs.length, active: readActive() });
    }
    if (p === '/api/workers') return json(res, 200, { workers: await workerInfo() });
    if (p === '/api/workers/models') return json(res, 200, await workerModels(url.searchParams.get('id') || ''));
    if (p === '/api/hosts') return json(res, 200, await hostStatus());
    if (p === '/api/settings') return json(res, 200, getSettings());
    if (p === '/api/setup') return json(res, 200, await setupStatus());
    if (p === '/api/office') return json(res, 200, await officeStatus());
    if (p === '/api/accounts') {
      // Usage of an idle account is only read when something asks; keep what the page shows fresh
      // (reading usage spends no tokens). At most once a minute, whatever the number of tabs.
      let refresh = url.searchParams.get('refresh') === '1';
      const m = accounts();
      if (!refresh && Date.now() - lastUsageRefresh > 60e3) {
        const st = await m.status();
        refresh = st.accounts.some(a => !a.usage || !a.usage.checkedAt || Date.now() - a.usage.checkedAt > 10 * 60e3);
      }
      if (refresh) lastUsageRefresh = Date.now();
      return json(res, 200, await m.status({ refresh }));
    }
    if (p === '/api/log') {
      const name = url.searchParams.get('name') || '';
      if (!/^[\w.-]+\.log$/.test(name)) return json(res, 400, { error: 'bad name' });
      const file = path.join(S.P.logs, name);
      if (path.dirname(file) !== S.P.logs || !fs.existsSync(file)) return json(res, 404, { error: 'not found' });
      const st = fs.statSync(file), max = 400 * 1024, len = Math.min(st.size, max);
      const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end((st.size > max ? `[… first ${st.size - max} bytes omitted]\n` : '') + buf.toString('utf8'));
    }
    res.writeHead(404); res.end('not found');
  } catch (e) { json(res, 500, { error: String(e && e.message || e) }); }
});
server.on('error', e => { if (e.code === 'EADDRINUSE') { console.error(`conductor dashboard: port ${PORT} is in use`); process.exit(98); } throw e; });
server.listen(PORT, HOST, () => {
  console.log(`conductor dashboard ${VERSION}: http://${HOST}:${PORT}`);
  usage.scan();
  workerInfo().catch(() => {});
  setTimeout(() => bridgeStatus(false).catch(() => {}), 3000); // so the Accounts page opens without waiting
  syncApply().catch(e => console.error(`conductor sync: ${e.message || e}`));
});
setInterval(() => usage.scan(), 60000).unref();
// A plugin update installs the new version next to this one (…/conductor/<version>). The session-start
// hook restarts an outdated dashboard, but where it cannot stop this process (Windows, Git Bash), the
// dashboard notices by itself: it frees the port and starts the newer copy in its place.
const semver = v => String(v).split('.').map(Number);
const newer = (a, b) => { const x = semver(a), y = semver(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
function newerInstall() {
  const parent = path.dirname(ROOT);
  let best = null;
  for (const name of (() => { try { return fs.readdirSync(parent); } catch { return []; } })()) {
    if (!/^\d+\.\d+\.\d+$/.test(name) || !newer(name, VERSION) || (best && !newer(name, path.basename(best)))) continue;
    const dir = path.join(parent, name);
    if (fs.existsSync(path.join(dir, 'dashboard', 'server.js'))) best = dir;
  }
  return best;
}
let handingOver = false;
// Work that a restart would cut off: a paired computer's call being answered or asked through
// here, or a job it started here. The newer version takes over once they are done.
let remoteCalls = 0;
const remoteBusy = () => remoteCalls > 0 || (remoteHost && [...remoteHost.jobs.values()].some(j => !j.done));
async function handOver(next) {
  if (handingOver || !next) return;
  if (remoteBusy()) { console.log(`conductor dashboard ${VERSION}: ${path.basename(next)} is installed; handing over when remote work ends`); return; }
  handingOver = true;
  console.log(`conductor dashboard ${VERSION}: ${path.basename(next)} is installed, handing over`);
  if (sync) await sync.stop().catch(() => {});
  server.close(() => {
    const log = fs.openSync(path.join(STATE, 'dashboard.log'), 'a');
    require('child_process').spawn(process.execPath, [path.join(next, 'dashboard', 'server.js')], { detached: true, stdio: ['ignore', log, log], env: process.env, windowsHide: true }).unref();
    setTimeout(() => process.exit(0), 300);
  });
  if (server.closeAllConnections) server.closeAllConnections();
}
setInterval(() => handOver(newerInstall()), 60000).unref();
// Claude account rotation, checked here too so a limit that resets (early or on time) is noticed
// without a prompt being sent. auto() throttles itself to CONDUCTOR_ACCOUNT_POLL (default 5 min)
// across hooks and this timer, and reads usage only (no tokens are spent).
let accountsBusy = false;
setInterval(async () => {
  if (accountsBusy) return;
  accountsBusy = true;
  try {
    const r = await accounts().auto({ reason: 'watch' });
    if (r.switched) ACC.notify(`${r.message} New sessions use it now; running ones at their next token refresh.`);
  } catch {} finally { accountsBusy = false; }
}, 60000).unref();
