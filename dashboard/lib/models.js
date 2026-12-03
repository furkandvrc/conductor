'use strict';
// Usage of every model Conductor can see, in one report:
//  • Claude Code: the token index over ~/.claude/projects (lib/usage.js). It includes delegated
//    Claude worker runs, which are Claude Code sessions too.
//  • Codex: its own session files (~/.codex/sessions/**/rollout-*.jsonl, token_count events), and
//    for delegated Codex runs (run with --ephemeral, so no session file) the "tokens used" total
//    that `codex exec` prints at the end of the worker log.
//  • Every delegated task (~/.claude/conductor/runs.jsonl): count, success and time per worker and
//    model. Workers whose CLI does not print token counts (Antigravity, Cursor, Copilot, …) show up
//    here by tasks and time only.
// Rows are keyed by source (the agent/CLI that ran the model) and model.
const fs = require('fs');
const path = require('path');
const { cost: priceCost } = require('./pricing');
const { localDate, repoName } = require('./usage');
const names = require('../../lib/modelnames');

const SOURCE_LABEL = { claude: 'Claude Code', codex: 'Codex', gemini: 'Antigravity', cursor: 'Cursor', copilot: 'GitHub Copilot', opencode: 'OpenCode', qwen: 'Qwen Code', local: 'Local' };

// ---------- Codex sessions ----------
function walk(dir, out, re) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, re);
    else if (e.isFile() && re.test(e.name)) out.push(p);
  }
  return out;
}
const projectOf = cwd => (cwd ? String(cwd).split(/[\\/]+/).filter(Boolean).pop() : '') || '(unknown)';

// One session file → { id, project, first, last, rows: { 'date|model': [in, out, 0, cachedIn, turns] } }
function parseCodexSession(text, nameOf = projectOf) {
  let model = 'codex', project = '(unknown)', id = '', first = null, last = null;
  const rows = {};
  for (const line of text.split('\n')) {
    if (line.indexOf('"turn_context"') < 0 && line.indexOf('"token_count"') < 0 && line.indexOf('"session_meta"') < 0) continue;
    let d; try { d = JSON.parse(line); } catch { continue; }
    const p = d.payload || {};
    if (d.type === 'session_meta') { id = p.id || id; if (p.cwd) project = nameOf(p.cwd); continue; }
    if (d.type === 'turn_context') { if (p.model) model = p.model; if (p.cwd) project = nameOf(p.cwd); continue; }
    if (p.type !== 'token_count' || !p.info || !p.info.last_token_usage) continue;
    const u = p.info.last_token_usage, date = localDate(d.timestamp);
    if (!date) continue;
    const cached = u.cached_input_tokens || 0;
    const k = `${date}|${model}`;
    const r = rows[k] || (rows[k] = [0, 0, 0, 0, 0]);
    r[0] += Math.max(0, (u.input_tokens || 0) - cached); r[1] += u.output_tokens || 0; r[3] += cached; r[4]++;
    if (!first || d.timestamp < first) first = d.timestamp;
    if (!last || d.timestamp > last) last = d.timestamp;
  }
  return { id, project, first, last, rows };
}

// "tokens used\n65,100" at the end of a `codex exec` log.
function codexLogTokens(text) {
  const m = text.match(/tokens used\s*\n\s*([\d.,]+)\s*(?:\n|$)/g);
  if (!m) return null;
  const n = Number(m[m.length - 1].replace(/tokens used/, '').replace(/[^\d]/g, ''));
  return isFinite(n) && n > 0 ? n : null;
}

class ModelUsage {
  constructor({ usage, readRuns, codexHome, logsDir, home }) {
    // Projects are named like the Claude Code index names them (the git repository), so one
    // project filter covers every source.
    this.nameOf = cwd => (usage.resolveRepos === false ? projectOf(cwd) : repoName(cwd, home));
    this.usage = usage;
    this.readRuns = readRuns;
    this.codexDirs = [path.join(codexHome, 'sessions'), path.join(codexHome, 'archived_sessions')];
    this.logsDir = logsDir;
    this.codexCache = new Map(); // file -> { sig, parsed }
    this.logCache = new Map();   // log file -> tokens|null
  }

  codexSessions() {
    const files = [];
    for (const d of this.codexDirs) walk(d, files, /^rollout-.*\.jsonl$/);
    const out = [];
    for (const f of files) {
      let st; try { st = fs.statSync(f); } catch { continue; }
      const sig = `${st.size}:${st.mtimeMs}`;
      let c = this.codexCache.get(f);
      if (!c || c.sig !== sig) {
        let parsed = null;
        try { parsed = parseCodexSession(fs.readFileSync(f, 'utf8'), this.nameOf); } catch {}
        c = { sig, parsed };
        this.codexCache.set(f, c);
      }
      if (c.parsed) out.push({ file: f, ...c.parsed });
    }
    return out;
  }

  runTokens(r) {
    if (r.worker !== 'codex' || !r.log) return null;
    const file = path.join(this.logsDir, path.basename(r.log));
    if (this.logCache.has(file)) return this.logCache.get(file);
    let n = null;
    try {
      const st = fs.statSync(file), len = Math.min(st.size, 64 * 1024);
      const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd);
      n = codexLogTokens(buf.toString('utf8'));
    } catch {}
    this.logCache.set(file, n);
    return n;
  }

  // Colour order: every model ever seen, by all-time weight, so a model keeps its colour on every
  // page and in every range.
  order(runs = this.readRuns(), codex = this.codexSessions(), now = Date.now()) {
    // Weighted by the last 30 days, so the models in use get the colours; older ones follow.
    const recent = localDate(now - 30 * 86400000), weight = {}, old = {};
    const bump = (id, date, w) => { const o = date >= recent ? weight : old; o[id] = (o[id] || 0) + w; };
    for (const [key, b] of Object.entries(this.usage.data.daily)) { const [date, , model] = key.split('|'); bump(names.canon(model, 'claude').id, date, (b[0] + b[1] + b[2] + b[3] + b[4] / 10) / 1e6); }
    for (const r of runs) bump(names.canon(r.model, r.worker).id, localDate(r.t * 1000) || '', 1);
    for (const x of codex) for (const k of Object.keys(x.rows)) { const [date, model] = k.split('|'); bump(names.canon(model, 'codex').id, date, 1); }
    const first = Object.keys(weight).sort((a, b) => weight[b] - weight[a]);
    return [...first, ...Object.keys(old).filter(id => !(id in weight)).sort((a, b) => old[b] - old[a])];
  }

  report(days, projectFilter, table, now = Date.now()) {
    const from = days > 0 ? localDate(now - (days - 1) * 86400000) : '0000-00-00';
    const today = localDate(now), monthStart = today.slice(0, 8) + '01';
    const zero = () => ({ in: 0, out: 0, cw: 0, cr: 0, tokens: 0, cost: 0, priced: true, requests: 0, tasks: 0, ok: 0, secs: 0 });
    const add = (a, b) => { for (const k of ['in', 'out', 'cw', 'cr', 'tokens', 'cost', 'requests', 'tasks', 'ok', 'secs']) a[k] += b[k] || 0; if (b.priced === false) a.priced = false; };
    const models = {}, sources = {}, projects = {}, byDay = {}, unpriced = new Set(), allProjects = new Set();
    const totals = zero(), todayT = zero(), monthT = zero();
    function put(date, source, model, project, v) {
      allProjects.add(project);
      if (projectFilter && project !== projectFilter) return;
      if (date === today) add(todayT, v);
      if (date >= monthStart) add(monthT, v);
      if (date < from) return;
      if (v.priced === false && v.tokens) unpriced.add(model);
      // Rows are models (Opus 5.5, GPT-6 Luna); the tool that ran them is a breakdown (via).
      const c = names.canon(model, source), mk = c.id;
      const row = models[mk] || (models[mk] = { key: mk, label: c.label, ids: [], via: {}, ...zero() });
      add(row, v);
      if (!row.ids.includes(model)) row.ids.push(model);
      add(row.via[source] || (row.via[source] = zero()), v);
      add(sources[source] || (sources[source] = { key: source, label: SOURCE_LABEL[source] || source, ...zero() }), v);
      add(projects[project] || (projects[project] = { key: project, ...zero() }), v);
      const day = byDay[date] || (byDay[date] = { sources: {}, models: {}, via: {} });
      add(day.sources[source] || (day.sources[source] = zero()), v);
      add(day.models[mk] || (day.models[mk] = zero()), v);
      add(day.via[`${mk}|${source}`] || (day.via[`${mk}|${source}`] = zero()), v);
      add(totals, v);
    }
    const tokenRow = (b, model, speed) => {
      const c = priceCost(b, model, speed, table);
      return { in: b[0], out: b[1], cw: b[2] + b[3], cr: b[4], tokens: b[0] + b[1] + b[2] + b[3] + b[4], cost: c || 0, priced: c !== null, requests: b[5] || 0 };
    };

    // Claude Code
    for (const [key, b] of Object.entries(this.usage.data.daily)) {
      const [date, project, model, , speed] = key.split('|');
      put(date, 'claude', model, project, tokenRow(b, model, speed));
    }
    // Codex sessions
    const codex = this.codexSessions();
    for (const s of codex) {
      for (const [k, v] of Object.entries(s.rows)) {
        const [date, model] = k.split('|');
        put(date, 'codex', model, s.project, tokenRow([v[0], v[1], 0, 0, v[3], v[4]], model, 's'));
      }
    }
    // Delegated tasks
    const runs = this.readRuns().filter(r => !r.legacy || r.worker);
    for (const r of runs) {
      const date = localDate(r.t * 1000);
      if (!date) continue;
      const model = r.model || '(default)';
      const v = { tasks: 1, ok: r.rc === 0 ? 1 : 0, secs: r.secs || 0 };
      const n = this.runTokens(r);
      if (n) { v.tokens = n; v.priced = false; }
      put(date, r.worker, model, r.dir ? this.nameOf(r.dir) : r.project || '(unknown)', v);
    }

    // Sessions: Claude Code (from the index) and Codex.
    const cl = this.usage.report(days, projectFilter, table, now);
    const sessions = cl.sessions.map(x => ({ source: 'claude', id: x.id, project: x.project, first: x.first, last: x.last, models: [...new Set(x.models.map(m => names.label(m, 'claude')))], requests: x.msgs, tokens: x.in + x.out + x.cw + x.cr, cost: x.cost }));
    for (const s of codex) {
      if (!s.last || localDate(s.last) < from) continue;
      if (projectFilter && s.project !== projectFilter) continue;
      let tokens = 0, requests = 0, c = 0; const ms = new Set();
      for (const [k, v] of Object.entries(s.rows)) { const model = k.split('|')[1]; ms.add(model); tokens += v[0] + v[1] + v[3]; requests += v[4]; c += priceCost([v[0], v[1], 0, 0, v[3]], model, 's', table) || 0; }
      sessions.push({ source: 'codex', id: s.id || path.basename(s.file), project: s.project, first: s.first, last: s.last, models: [...new Set([...ms].map(m => names.label(m, 'codex')))], requests, tokens, cost: c });
    }
    sessions.sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);

    const list = o => Object.values(o).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens || b.tasks - a.tasks);
    const modelOrder = this.order(runs, codex);
    const daysOut = [];
    if (days > 0) for (let i = days - 1; i >= 0; i--) { const d = localDate(now - i * 86400000); daysOut.push({ date: d, ...(byDay[d] || { sources: {}, models: {}, via: {} }) }); }
    else for (const d of Object.keys(byDay).sort()) daysOut.push({ date: d, ...byDay[d] });
    return {
      days: daysOut, totals, today: todayT, month: monthT,
      sources: list(sources), models: list(models), projects: list(projects), modelOrder,
      sessions: sessions.slice(0, 200), sessionCount: sessions.length,
      subagents: cl.subagents, allProjects: [...allProjects].sort(),
      unpriced: [...unpriced], tokenless: Object.values(sources).filter(x => x.tasks && !x.tokens && x.key !== 'claude').map(x => x.key), indexing: cl.indexing,
    };
  }
}

module.exports = { ModelUsage, parseCodexSession, codexLogTokens, SOURCE_LABEL };
