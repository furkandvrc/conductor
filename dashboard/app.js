'use strict';
/* global t, LANG, LOCALE, setLang */
// ───────────────────────── helpers ─────────────────────────
const $ = (sel, el = document) => el.querySelector(sel);
const main = $('#main');
const tipEl = $('#tip');
const SVGNS = 'http://www.w3.org/2000/svg';

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const real = xs => xs.flat(Infinity).filter(x => x != null && x !== false);
function s(tag, attrs = {}, text) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
}
const NF = new Intl.NumberFormat(LOCALE);
const CF = new Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: 1 });
const usd = v => new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: Math.abs(v) < 1 && v !== 0 ? 3 : 2 }).format(v || 0);
const usdAxis = v => new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'USD', maximumFractionDigits: v < 10 && v % 1 ? 1 : 0 }).format(v);
const tok = v => CF.format(v || 0);
const pct = v => isFinite(v) ? new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 0 }).format(v) : '–';
function dur(sec) {
  if (sec == null || isNaN(sec)) return '–';
  const n = Math.round(sec);
  if (n < 60) return t('dur.s', { s: n });
  if (n < 3600) return t('dur.m', { m: Math.floor(n / 60), s: n % 60 });
  return t('dur.h', { h: Math.floor(n / 3600), m: Math.floor((n % 3600) / 60) });
}
const dt = v => new Date(typeof v === 'number' ? v * 1000 : v).toLocaleString(LOCALE, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const dayLabel = d => new Date(d + 'T12:00:00').toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
const dayTitle = d => new Date(d + 'T12:00:00').toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' });
function rel(v) {
  const sec = Date.now() / 1000 - (typeof v === 'number' ? v : new Date(v).getTime() / 1000);
  if (sec < 60) return t('time.now');
  if (sec < 3600) return t('time.min', { n: Math.floor(sec / 60) });
  if (sec < 86400) return t('time.hour', { n: Math.floor(sec / 3600) });
  return t('time.day', { n: Math.floor(sec / 86400) });
}
function localDay(ts) { const d = new Date(ts * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function lastDays(n) { const out = []; for (let i = n - 1; i >= 0; i--) out.push(localDay(Date.now() / 1000 - i * 86400)); return out; }
const fmtErrors = errs => (errs || []).map(e => typeof e === 'string' ? e : t('err.' + e.code, { field: e.field })).join(' · ');

async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok && r.status !== 400) throw new Error(`${path} → ${r.status}`);
  return r.json();
}
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conductor': '1' }, body: JSON.stringify(body || {}) });

// ───────────────────────── identity & colors ─────────────────────────
// Categorical slots in fixed order per entity (validated reference palette, light and dark).
// Models are named and coloured the same everywhere (lib/modelnames.js, served as /modelnames.js).
// Colours follow the all-time model order from the server, so a model keeps its colour.
const MN = window.ModelNames;
let MORDER = [];
const loadModelOrder = async () => { try { MORDER = (await api('/api/modelorder')).order || []; } catch {} };
const mcolorId = id => { const i = MORDER.indexOf(id); return i >= 0 && i < 8 ? `var(--s${i + 1})` : 'var(--sx)'; };
const mcolor = (m, w) => mcolorId(MN.canon(m, w).id);
const modelName = m => MN.label(m, 'claude');
const modelColor = m => mcolor(m, 'claude');
// A model pill, with the tool that ran it in small type ("Sonnet 5.5 · Antigravity").
function mpill(model, worker) {
  const c = MN.canon(model, worker);
  return h('span', { class: 'pill' }, h('i', { class: 'sw', style: `background:${mcolorId(c.id)}` }), c.label, worker ? h('span', { class: 'via' }, TOOL_NAME[worker] || (WK[worker] || { label: worker }).label) : null);
}
const TOKEN_SERIES = () => [
  { key: 'in', label: t('tok.in'), color: 'var(--s1)' },
  { key: 'out', label: t('tok.out'), color: 'var(--s2)' },
  { key: 'cw', label: t('tok.cw'), color: 'var(--s3)' },
  { key: 'cr', label: t('tok.cr'), color: 'var(--s4)' },
];
// Worker identity: label + a categorical slot in fixed registry order (validated palette, 8 slots),
// filled from /api/workers. Unknown or overflow workers fall back to neutral grey.
let WK = {}, WK_ORDER = [];
function setWorkers(list) {
  WK = {}; WK_ORDER = [];
  list.forEach((w, i) => { WK[w.id] = { label: w.label, color: i < 8 ? `var(--s${i + 1})` : 'var(--sx)', usable: w.enabled && w.available }; });
  WK_ORDER = [...list.filter(w => w.enabled && w.available), ...list.filter(w => !(w.enabled && w.available))].map(w => w.id);
}
const loadWorkers = async () => { const r = await api('/api/workers'); setWorkers(r.workers); return r.workers; };

// ───────────────────────── tooltip ─────────────────────────
function showTip(e, title, rows, total, body) {
  tipEl.replaceChildren(h('b', {}, title),
    ...rows.map(([label, color, value]) => h('div', { class: 'r' }, h('span', {}, h('i', { class: 'sw', style: `background:${color}` }), label), h('span', { class: 'num' }, value))),
    total != null ? h('div', { class: 'r tot' }, h('span', {}, t('common.total')), h('span', { class: 'num' }, total)) : '',
    body ? h('div', { class: 'body' }, body) : '');
  tipEl.hidden = false;
  const r = tipEl.getBoundingClientRect();
  let x = e.clientX + 14, y = e.clientY + 14;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
  if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 14;
  tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
}
const hideTip = () => { tipEl.hidden = true; };

// ───────────────────────── charts ─────────────────────────
function niceTicks(max, count = 4) {
  if (!(max > 0)) return [0, 1];
  const raw = max / count, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(st => st >= raw) || 10 * mag;
  const out = []; for (let v = 0; v <= max + step * 0.001; v += step) out.push(+v.toFixed(10));
  if (out[out.length - 1] < max) out.push(+(out[out.length - 1] + step).toFixed(10));
  return out;
}
const legend = series => h('div', { class: 'legend' }, series.map(se => h('span', {}, h('i', { style: `background:${se.color}` }), se.label)));
function roundTop(x, y, w, hgt, r, fill) {
  r = Math.max(0, Math.min(r, w / 2, hgt));
  return s('path', { d: `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`, fill });
}
// Stacked columns: one per label, segments in series order (2px surface gap), rounded top, hover tooltip per column.
function stackedBars(el, cfg) {
  let lastW = 0;
  const draw = () => {
    const W = Math.max(280, el.clientWidth);
    if (W === lastW) return; lastW = W;
    el.replaceChildren();
    const H = cfg.height || 220, L = 56, R = 6, T = 8, B = 22;
    const n = cfg.labels.length, pw = W - L - R, ph = H - T - B, bw = pw / Math.max(1, n);
    const barW = Math.max(2, Math.min(26, bw * 0.68));
    const totals = cfg.labels.map((_, i) => cfg.series.reduce((a, se) => a + (cfg.data(i, se.key) || 0), 0));
    const ticks = niceTicks(Math.max(...totals, 0));
    const max = ticks[ticks.length - 1] || 1;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': cfg.aria || '' });
    for (const tk of ticks) {
      const y = T + ph - (tk / max) * ph;
      svg.append(s('line', { x1: L, x2: W - R, y1: y, y2: y, class: tk === 0 ? 'bl' : 'gl' }));
      svg.append(s('text', { x: L - 8, y: y + 4, 'text-anchor': 'end', class: 'ax' }, cfg.axisFmt(tk)));
    }
    const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(pw / 56))));
    cfg.labels.forEach((lab, i) => {
      const cx = L + bw * i + bw / 2;
      const segs = cfg.series.map(se => ({ se, v: cfg.data(i, se.key) || 0 })).filter(g => g.v > 0);
      let y = T + ph;
      segs.forEach((g, j) => {
        const full = (g.v / max) * ph, gap = j > 0 ? 2 : 0, hh = Math.max(0, full - gap), yy = y - full;
        if (hh > 0) svg.append(j === segs.length - 1 ? roundTop(cx - barW / 2, yy, barW, hh, 4, g.se.color) : s('rect', { x: cx - barW / 2, y: yy + gap, width: barW, height: hh, fill: g.se.color }));
        y = yy;
      });
      if (i % every === 0) svg.append(s('text', { x: cx, y: H - 5, 'text-anchor': 'middle', class: 'ax' }, cfg.xfmt ? cfg.xfmt(lab) : lab));
      const hit = s('rect', { x: L + bw * i, y: T, width: bw, height: ph, class: 'hit' });
      hit.addEventListener('mousemove', e => showTip(e, cfg.xtitle ? cfg.xtitle(lab) : lab, segs.slice().reverse().map(g => [g.se.label, g.se.color, cfg.fmt(g.v)]), segs.length > 1 ? cfg.fmt(totals[i]) : null));
      hit.addEventListener('mouseleave', hideTip);
      svg.append(hit);
    });
    el.append(svg);
    const used = cfg.series.filter(se => cfg.labels.some((_, i) => (cfg.data(i, se.key) || 0) > 0));
    if (used.length > 1) el.append(legend(used));
    if (!used.length) el.append(h('div', { class: 'note' }, t('common.noData')));
  };
  draw();
  new ResizeObserver(() => draw()).observe(el);
}
function hbars(items, fmt, color = 'var(--s1)') {
  const max = Math.max(...items.map(i => i.value), 0) || 1;
  if (!items.length) return h('div', { class: 'empty' }, t('common.noData'));
  return h('div', { class: 'hbars' }, items.map(it => h('div', { class: 'hbar', title: `${it.label}: ${fmt(it.value)}` },
    h('span', { class: 'nm' }, it.label),
    h('span', { class: 'tr' }, h('i', { style: `width:${Math.max(1.5, it.value / max * 100)}%;background:${it.color || color}` })),
    h('span', { class: 'vl' }, fmt(it.value)))));
}
function stackLine(parts) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  return h('div', {},
    h('div', { class: 'stack', role: 'img', 'aria-label': parts.map(p => `${p.label} ${pct(p.value / total)}`).join(', ') },
      parts.filter(p => p.value > 0).map(p => h('i', { style: `width:${p.value / total * 100}%;background:${p.color}`, title: `${p.label}: ${tok(p.value)} (${pct(p.value / total)})` }))),
    h('div', { class: 'legend' }, parts.map(p => h('span', {}, h('i', { style: `background:${p.color}` }), `${p.label} · ${tok(p.value)} · ${pct(p.value / total)}`))));
}
// Sortable table. cols: {key,label,num?,fmt?,sortv?,nosort?}
function table(cols, rows, opts = {}) {
  let key = opts.sort || null, dir = opts.dir || -1;
  const wrap = h('div', { class: 'tw' });
  const draw = () => {
    const col = cols.find(c => c.key === key);
    const sorted = col ? [...rows].sort((a, b) => {
      const va = col.sortv ? col.sortv(a) : a[key], vb = col.sortv ? col.sortv(b) : b[key];
      return (va > vb ? 1 : va < vb ? -1 : 0) * dir;
    }) : rows;
    const shown = sorted.slice(0, opts.limit || 500);
    wrap.replaceChildren(h('table', {},
      h('thead', {}, h('tr', {}, cols.map(c => h('th', {
        class: c.num ? 'n' : '', 'data-sort': c.nosort ? null : '1', scope: 'col', 'aria-sort': c.key === key ? (dir > 0 ? 'ascending' : 'descending') : null,
        onclick: c.nosort ? null : () => { if (key === c.key) dir = -dir; else { key = c.key; dir = c.num ? -1 : 1; } draw(); },
      }, c.label, c.key === key ? (dir > 0 ? ' ↑' : ' ↓') : '')))),
      h('tbody', {}, shown.length ? shown.map(r => h('tr', { class: opts.onRow ? 'click' : '', tabindex: opts.onRow ? '0' : null,
        onclick: opts.onRow ? () => opts.onRow(r) : null, onkeydown: opts.onRow ? e => { if (e.key === 'Enter') opts.onRow(r); } : null },
        cols.map(c => h('td', { class: c.num ? 'n' : '' }, c.fmt ? c.fmt(r[c.key], r) : (r[c.key] ?? '–'))))) :
        h('tr', {}, h('td', { colspan: cols.length, class: 'empty' }, opts.empty || t('common.none'))))),
      sorted.length > shown.length ? h('div', { class: 'note' }, t('common.showing', { shown: shown.length, total: sorted.length })) : '');
  };
  draw();
  return wrap;
}

// ───────────────────────── layout bits ─────────────────────────
const pageHead = (title, sub, ...right) => h('div', { class: 'ph' }, h('div', {}, h('h1', {}, title), sub ? h('p', {}, sub) : null), h('div', { class: 'filters' }, right));
const kpi = (label, value, sub, meter) => h('div', { class: 'card kpi' }, h('div', { class: 'l' }, label), h('div', { class: 'v' }, value), sub ? h('div', { class: 's' }, sub) : null, meter || null);
function budgetMeter(spent, limit) {
  if (!(limit > 0)) return null;
  const r = spent / limit;
  return h('div', {}, h('div', { class: 'meter' + (r > 1 ? ' over' : ''), role: 'meter', 'aria-valuenow': Math.round(r * 100), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${Math.min(100, r * 100)}%` })),
    h('div', { class: 's' }, t('budget.line', { limit: usd(limit), pct: pct(r) }) + (r > 1 ? t('budget.over') : '')));
}
const seg = (options, current, onChange) => h('div', { class: 'seg', role: 'group' }, options.map(([v, label]) => h('button', { class: v === current ? 'on' : '', 'aria-pressed': String(v === current), onclick: () => onChange(v) }, label)));
const card = (title, sub, ...body) => h('section', { class: 'card' }, h('h2', {}, title, sub ? h('small', {}, sub) : null), body);
const card2 = card;
function wpill(id) { const w = WK[id] || { label: id, color: 'var(--sx)' }; return h('span', { class: 'pill' }, h('i', { class: 'sw', style: `background:${w.color}` }), w.label); }
const elapsed = r => h('span', { class: 'elapsed', 'data-t': r.t }, dur(Date.now() / 1000 - r.t));
// rc 6 / 7: delegate and gen-image stopped on a quota/usage limit or a missing sign-in
const failText = r => r.rc === 6 || r.reason === 'limit' ? t('common.limit') : r.rc === 7 || r.reason === 'auth' ? t('common.auth') : t('common.fail', { rc: r.rc });
const status = r => r.running ? h('span', { class: 'running' }, t('tk.running')) : r.rc === 0 ? h('span', { class: 'ok' }, t('common.ok')) : h('span', { class: 'fail', title: t('common.fail', { rc: r.rc }) }, failText(r));

const dlg = $('#dlg');
$('#dlgClose').addEventListener('click', () => dlg.close());
function openDialog(title, ...body) { $('#dlgTitle').textContent = title; $('#dlgBody').replaceChildren(...real(body)); dlg.showModal(); }
function openRun(r) {
  const logBox = h('pre', {}, '');
  const name = !r.running && r.log ? r.log.split('/').pop() : '';
  openDialog(t('tk.detail'),
    h('div', { class: 'bar' }, mpill(r.model, r.worker), status(r), h('span', { class: 'pill box' }, r.running ? elapsed(r) : dur(r.secs)), r.write ? h('span', { class: 'pill box' }, t('common.write')) : null, r.project ? h('span', { class: 'pill box' }, r.project) : null, h('span', { class: 'note' }, dt(r.t))),
    h('h3', {}, t('tk.task')), h('pre', {}, r.task || (r.legacy ? t('tk.noText') : t('tk.empty2'))),
    h('h3', {}, t('tk.report')), h('pre', {}, r.report || (r.running ? t('tk.reportLater') : t('tk.empty2'))),
    name ? [h('h3', {}, t('tk.log') + ' ', h('button', { class: 'btn', onclick: async e => {
      e.target.disabled = true; logBox.textContent = t('common.loading');
      try { const res = await fetch('/api/log?name=' + encodeURIComponent(name)); logBox.textContent = res.ok ? await res.text() : t('tk.logFail', { s: res.status }); } catch { logBox.textContent = t('tk.logFail', { s: '-' }); }
    } }, t('tk.load'))), logBox] : null);
}

// ───────────────────────── pages ─────────────────────────
const state = { usDays: 30, usProject: '', usModel: '', usMetric: 'cost', taskModel: '', taskWorker: '', taskStatus: '', taskQuery: '', taskDays: 7, scoreDays: 7 };
const RANGES = () => [[1, t('range.24h')], [7, t('common.days', { n: 7 })], [30, t('common.days', { n: 30 })], [0, t('common.all')]];

function setupCard(st) {
  const missing = st.items.filter(i => !i.ok);
  if (!missing.length) return null;
  const okN = st.items.length - missing.length;
  return h('section', { class: 'card setup' },
    h('h2', {}, t('setup.title'), h('small', {}, t('setup.sub', { ok: okN, n: st.items.length }))),
    h('ul', { class: 'checklist' }, st.items.map(i => h('li', { class: i.ok ? 'done' : '' },
      h('span', { class: i.ok ? 'ok' : (i.required ? 'fail' : 'note'), 'aria-hidden': 'true' }, i.ok ? '✓' : (i.required ? '✗' : '○')), ' ', t('setup.' + i.id),
      !i.ok && i.hint ? h('code', { class: 'mono' }, i.hint) : null,
      !i.ok && i.id === 'endpoint_any' ? h('a', { href: '#/workers' }, t('setup.configure')) : null,
      !i.ok && i.id === 'pixel_hooks' ? h('a', { href: '#/office' }, t('setup.configure')) : null))));
}

// The score: one staff per worker, one mark per task, placed by when it ran. Runs in flight breathe at the right edge.
function scoreTicks(days, from, span) {
  const out = [], d = new Date(from * 1000);
  if (days === 1) {
    d.setMinutes(0, 0, 0); d.setHours(d.getHours() + (6 - d.getHours() % 6));
    for (; d.getTime() / 1000 < from + span; d.setHours(d.getHours() + 6)) out.push({ at: d.getTime() / 1000, label: d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }) });
  } else {
    const step = days > 7 ? 5 : 1;
    d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + 1);
    for (; d.getTime() / 1000 < from + span; d.setDate(d.getDate() + step)) out.push({ at: d.getTime() / 1000, label: dayLabel(localDay(d.getTime() / 1000)) });
  }
  return out;
}
function scoreCard(runs, active) {
  const box = h('section', { class: 'card score' });
  const draw = () => {
    const days = state.scoreDays || 30, now = Date.now() / 1000, span = days * 86400, from = now - span;
    const pos = v => (Math.max(from, v) - from) / span * 100;
    const done = runs.filter(r => !r.legacy && r.t >= from), shown = [...done, ...active];
    // One lane per model that worked in this range (the tools that ran it in small type).
    const lanes = new Map();
    for (const r of shown) {
      const c = MN.canon(r.model, r.worker);
      const l = lanes.get(c.id) || lanes.set(c.id, { id: c.id, label: c.label, via: new Set(), n: 0 }).get(c.id);
      l.via.add(TOOL_NAME[r.worker] || (WK[r.worker] || { label: r.worker }).label); l.n++;
    }
    const ids = [...lanes.values()].sort((a, b) => (MORDER.indexOf(a.id) + 1 || 999) - (MORDER.indexOf(b.id) + 1 || 999));
    const ok = done.filter(r => r.rc === 0).length;
    const ticks = scoreTicks(days, from, span).filter(k => pos(k.at) < 92);
    const lines = ticks.map(k => h('i', { class: 'tickline', style: `left:${pos(k.at)}%` }));
    const mark = r => {
      const end = r.running ? now : r.t, left = pos(end - (r.secs || 0));
      const c = mcolor(r.model, r.worker), name = `${MN.label(r.model, r.worker)} · ${TOOL_NAME[r.worker] || (WK[r.worker] || { label: r.worker }).label}`;
      return h('button', { class: 'mark' + (r.running ? ' on' : r.rc ? ' bad' : ''), style: `left:${left}%;width:${pos(end) - left}%;--c:${c}`, 'aria-label': `${name}, ${dt(end)}, ${r.running ? t('tk.running') : r.rc ? t('tk.fail') : t('tk.ok')}: ${(r.task || '').slice(0, 80)}`,
        onclick: () => openRun(r), onmouseleave: hideTip,
        onmousemove: e => showTip(e, `${name}, ${dt(end)}`, [[t('col.status'), c, r.running ? t('tk.running') : r.rc ? failText(r) : t('common.ok')], [t('col.duration'), c, dur(r.running ? now - r.t : r.secs)]], null, r.task) });
    };
    box.replaceChildren(...real([
      h('div', { class: 'score-head' },
        h('h2', {}, t('score.title'), h('small', {}, done.length ? t('score.sub', { n: NF.format(done.length), pct: pct(ok / done.length), time: dur(done.reduce((a, r) => a + (r.secs || 0), 0)) }) : t('score.empty'))),
        seg(RANGES().slice(0, 3), days, v => { state.scoreDays = v; draw(); })),
      ids.length ? ids.map(l => h('div', { class: 'staff' },
        h('div', { class: 'who', title: `${l.label} · ${[...l.via].join(', ')}` }, h('i', { class: 'sw', style: `background:${mcolorId(l.id)}` }), h('span', { class: 'who-txt' }, h('span', { class: 'clamp1' }, l.label), h('span', { class: 'via' }, [...l.via].join(', ')))),
        h('div', { class: 'lane' }, lines.map(x => x.cloneNode()), shown.filter(r => MN.canon(r.model, r.worker).id === l.id).map(mark)))) : h('div', { class: 'empty' }, t('score.emptyLanes')),
      h('div', { class: 'axis' }, h('span', {}), h('div', { class: 'ticks' }, ticks.filter((_, i) => i % Math.ceil(ticks.length / Math.max(1, Math.floor((Math.min(innerWidth, 1280) - 230) / 64))) === 0).map(k => h('span', { style: `left:${pos(k.at)}%` }, k.label)), h('span', { class: 'end', style: 'left:100%' }, t('score.now')))),
      h('div', { class: 'score-key' }, h('span', {}, h('i', {}), t('tk.ok')), h('span', {}, h('i', { class: 'bad' }), t('tk.fail')), h('span', {}, h('i', { class: 'on' }), t('tk.running')))]));
  };
  draw();
  return box;
}
function nowCard(active) {
  if (!active.length) return null;
  return h('section', { class: 'card now' }, h('h2', {}, t('now.title')), active.map(r => h('div', { class: 'now-row', tabindex: '0', role: 'button', onclick: () => openRun(r), onkeydown: e => { if (e.key === 'Enter') openRun(r); } },
    h('i', { class: 'pulse', 'aria-hidden': 'true' }), mpill(r.model, r.worker), h('span', { class: 'clamp1' }, r.task || '–'), r.project ? h('span', { class: 'note' }, r.project) : null, h('span', { class: 'note num' }, elapsed(r)))));
}

// One tile per place: what is happening there, coloured by whether it needs you, linking to it.
function statusRow(active, finished, ws, acc, sy) {
  const tile = (href, cls, l, v, s) => h('a', { class: 'stile ' + cls, href }, h('span', { class: 'l' }, l), h('span', { class: 'v' }, v), h('span', { class: 's' }, s || '\u00a0'));
  const work = active.length
    ? tile('#/tasks', 'live', t('sx.work'), t('sx.runningN', { n: NF.format(active.length) }), active.map(r => MN.label(r.model, r.worker)).join(', '))
    : tile('#/tasks', '', t('sx.work'), t('sx.idle'), finished.length ? t('sx.lastDone', { ago: rel(finished[0].t) }) : t('sx.noneYet'));
  const on = (ws || []).filter(w => w.enabled), ready = on.filter(w => w.available), lost = on.filter(w => !w.available);
  const workers = tile('#/workers', !ready.length ? 'bad' : lost.length ? 'warn' : 'good', t('sx.workers'), t('sx.readyN', { n: NF.format(ready.length) }),
    lost.length ? t('sx.notFound', { list: lost.map(w => w.label).join(', ') }) : ready.map(w => w.label).join(', '));
  const a = acc && acc.accounts && (acc.accounts.find(x => x.active) || acc.accounts[0]);
  const p5 = a && a.usage && a.usage.five_hour && typeof a.usage.five_hour.pct === 'number' ? Math.round(a.usage.five_hour.pct) : null;
  const pw = a && a.usage && a.usage.seven_day && typeof a.usage.seven_day.pct === 'number' ? Math.round(a.usage.seven_day.pct) : null;
  const claude = a
    ? tile('#/accounts', a.blockedUntil ? 'bad' : Math.max(p5 || 0, pw || 0) >= 75 ? 'warn' : 'good', t('sx.claude'), a.name,
      [p5 != null ? t('sx.h5', { p: p5 }) : '', pw != null ? t('sx.week', { p: pw }) : '', acc.accounts.length > 1 ? t('sx.accountsN', { n: acc.accounts.length }) : ''].filter(Boolean).join(' · '))
    : tile('#/accounts', '', t('sx.claude'), t('sx.oneAccount'), t('sx.addAccount'));
  const peers = (sy && sy.peers) || [], up = peers.filter(p => p.online);
  const pcs = !sy || !sy.on
    ? tile('#/devices', '', t('sx.pcs'), t('sx.syncOff'), t('sx.syncOffSub'))
    : !peers.length ? tile('#/devices', '', t('sx.pcs'), t('sx.noPeers'), t('sx.pairOne'))
      : tile('#/devices', up.length ? 'good' : 'warn', t('sx.pcs'), t('sx.pairedN', { n: NF.format(peers.length) }), up.length ? t('sx.online', { list: up.map(p => p.name).join(', ') }) : t('sx.offline'));
  return h('nav', { class: 'status', 'aria-label': t('sx.aria') }, work, workers, claude, pcs);
}

async function pageOverview() {
  const seq = routeSeq;
  const [m, runsR, set, setup, acc, ws, sy] = await Promise.all([api('/api/models?days=30'), api('/api/runs?limit=5000'), api('/api/settings'), api('/api/setup'), api('/api/accounts').catch(() => null), loadWorkers(), api('/api/sync').catch(() => null)]);
  if (seq !== routeSeq) return;
  setIdx(m.indexing);
  const runs = runsR.runs, active = runsR.active || [], since7 = Date.now() / 1000 - 7 * 86400;
  const finished = runs.filter(r => !r.legacy), recent = finished.filter(r => r.t >= since7).slice(0, 7);
  const T = m.totals, c = set.conductor;
  const lead = active.length ? t('lead.running', { n: NF.format(active.length) }) : finished.length ? t('lead.idle', { ago: rel(finished[0].t) }) : t('lead.none');
  main.replaceChildren(h('div', {},
    setupCard(setup),
    h('p', { class: 'lead' }, lead),
    statusRow(active, finished, ws, acc, sy),
    nowCard(active),
    scoreCard(runs, active),
    h('div', { class: 'ledger' },
      kpi(t('ov.today'), usd(m.today.cost), t('ov.tokensTasks', { tokens: tok(m.today.tokens), tasks: NF.format(m.today.tasks) }), budgetMeter(m.today.cost, +c.CONDUCTOR_BUDGET_DAILY)),
      kpi(t('ov.month'), usd(m.month.cost), t('ov.tokens', { tokens: tok(m.month.tokens) }), budgetMeter(m.month.cost, +c.CONDUCTOR_BUDGET_MONTHLY)),
      kpi(t('ov.tokens30'), tok(T.tokens), t('ov.modelsSub', { n: NF.format(m.models.length) })),
      kpi(t('ov.delegated30'), NF.format(T.tasks), T.tasks ? t('ov.delegatedKpi', { pct: pct(T.ok / T.tasks), time: dur(T.secs) }) : t('ov.noTasksShort'))),
    h('p', { class: 'note cost-note' }, t('cost.noteAll'), ' ', h('a', { href: '#/usage' }, t('ov.toUsage'))),
    h('div', { class: 'grid g2 mt' },
      card(t('ov.dailyCost'), t('ov.byModel'), h('div', { class: 'chart', id: 'cCost' })),
      acc && acc.accounts && acc.accounts.length ? accountsMini(acc) : card(t('ov.byModelTitle'), t('common.days', { n: 30 }), modelBars(m.models, 'cost'))),
    h('div', { class: 'grid g2 mt' },
      card(t('ov.recent'), t('common.days', { n: 7 }), recent.length ? h('div', {}, recent.map(r => h('div', { class: 'bar recent', tabindex: '0', role: 'button', onclick: () => openRun(r), onkeydown: e => { if (e.key === 'Enter') openRun(r); } },
        mpill(r.model, r.worker), h('span', { class: 'clamp1' }, r.task || '–'), status(r), h('span', { class: 'note' }, rel(r.t))))) : h('div', { class: 'empty' }, finished.length ? [t('ov.noRecent'), ' ', h('a', { href: '#/tasks' }, t('ov.allTasks'))] : t('ov.noTasks'))),
      card(t('ov.projects'), t('ov.projectsSub'), hbars(m.projects.filter(p => p.cost > 0).slice(0, 7).map(p => ({ label: p.key, value: p.cost })), usd))),
  ));
  usageChart($('#cCost'), m, 'cost', '', 200);
}

// ───────────── usage of every model ─────────────
// Models are what the page is about (Opus 5.5, GPT-6 Luna, Gemini image); the tool that ran
// them (Claude Code, Codex, Antigravity…) is shown as "via".
// The tool, named as a tool: the "gemini" worker is the Antigravity CLI (Gemini is a model family).
const TOOL_NAME = { gemini: 'Antigravity' };
const SRC = id => ({ color: 'var(--sx)', ...(WK[id] || {}), label: TOOL_NAME[id] || (WK[id] || {}).label || id });
const METRIC = {
  cost: { fmt: v => usd(v), axis: usdAxis },
  tokens: { fmt: v => tok(v), axis: v => tok(v) },
  tasks: { fmt: v => `${NF.format(v)} ${t('us.tasksWord')}`, axis: v => NF.format(v) },
};
// Cost of a row; a row that is partly unpriced (e.g. Claude plus Codex tokens) shows its priced part with a mark.
const costCell = (v, r) => (!r.tokens ? '–' : r.priced ? usd(v) : v > 0 ? h('span', { title: t('us.partPriced') }, usd(v), h('sup', { class: 'note' }, ' +')) : h('span', { class: 'note', title: t('us.unpricedTip') }, t('us.noPrice')));
const viaList = row => h('span', { class: 'via' }, Object.keys(row.via || {}).map(w => SRC(w).label).join(', '));
// Daily stacked columns: by model, or, for one model, by the tool that ran it.
function usageChart(el, u, metric, model, height = 230) {
  const row = model && u.models.find(x => x.key === model);
  const series = row
    ? Object.keys(row.via).map(w => ({ key: `${row.key}|${w}`, label: SRC(w).label, color: SRC(w).color }))
    : u.models.map(x => ({ key: x.key, label: x.label, color: mcolorId(x.key) }));
  const days = u.days.map(d => d.date);
  stackedBars(el, {
    labels: days, height, series,
    data: (i, k) => ((row ? u.days[i].via : u.days[i].models)[k] || {})[metric] || 0,
    fmt: METRIC[metric].fmt, axisFmt: METRIC[metric].axis,
    xfmt: days.length > 120 ? d => d.slice(0, 7) : dayLabel, xtitle: dayTitle, aria: t('us.chart.' + metric),
  });
}
const modelBars = (models, metric) => hbars(models.filter(x => x[metric] > 0).map(x => ({ label: x.label, value: x[metric], color: mcolorId(x.key) })), METRIC[metric].fmt);

async function pageUsage() {
  const seq = routeSeq;
  const q = `days=${state.usDays}${state.usProject ? '&project=' + encodeURIComponent(state.usProject) : ''}`;
  const [u] = await Promise.all([api('/api/models?' + q), loadWorkers()]);
  if (seq !== routeSeq) return;
  setIdx(u.indexing);
  const row = state.usModel && u.models.find(x => x.key === state.usModel);
  const sel = row ? row.key : '';
  const T = row || u.totals;
  const sessions = row ? u.sessions.filter(x => x.models.includes(row.label)) : u.sessions;
  // A model without that measure (no price, no token counts) falls back to one it has.
  const metric = T[state.usMetric] > 0 ? state.usMetric : T.tokens > 0 ? 'tokens' : T.tasks > 0 ? 'tasks' : state.usMetric;
  const cacheIn = T.in + T.cw + T.cr;

  const chip = (key, label, x) => h('button', { class: 'chip' + (key === sel ? ' on' : ''), 'aria-pressed': String(key === sel), onclick: () => { state.usModel = key; route(); } },
    h('span', { class: 'chip-name' }, key ? h('i', { class: 'sw', style: `background:${mcolorId(key)}` }) : null, label),
    h('span', { class: 'chip-val' }, x.cost ? usd(x.cost) : x.tokens ? tok(x.tokens) + ' ' + t('us.tok') : `${NF.format(x.tasks)} ${t('us.tasksWord')}`));
  const projectSel = h('select', { 'aria-label': t('col.project'), onchange: e => { state.usProject = e.target.value; route(); } },
    h('option', { value: '' }, t('common.allProjects')), u.allProjects.map(p => h('option', { value: p, selected: p === state.usProject ? true : null }, p)));
  const chartBox = h('div', { class: 'chart' });
  const metricSeg = seg([['cost', t('us.m.cost')], ['tokens', t('us.m.tokens')], ['tasks', t('us.m.tasks')]], metric, v => { state.usMetric = v; route(); });
  const mixParts = TOKEN_SERIES().map(x => ({ label: x.label, color: x.color, value: T[x.key] }));
  const viaRows = row ? Object.entries(row.via).map(([w, v]) => ({ key: w, ...v })) : u.sources;

  main.replaceChildren(h('div', {},
    pageHead(t('us.title'), t('us.sub'),
      seg([[1, t('range.24h')], [7, t('common.days', { n: 7 })], [30, t('common.days', { n: 30 })], [90, t('common.days', { n: 90 })], [0, t('common.all')]], state.usDays, v => { state.usDays = v; route(); }), projectSel),
    h('div', { class: 'chips', role: 'group', 'aria-label': t('us.modelsGroup') }, chip('', t('us.allModels'), u.totals), u.models.map(x => chip(x.key, x.label, x))),
    h('div', { class: 'ledger' },
      kpi(t('us.cost'), T.tokens && !T.priced && !T.cost ? t('us.noPrice') : usd(T.cost), T.priced || !T.tokens ? t('us.costSub') : t('us.partPricedShort')),
      kpi(t('us.tokens'), tok(T.tokens), T.tokens ? (T.in + T.out + T.cr > 0 ? t('us.tokensSub', { out: tok(T.out), cache: pct(T.cr / Math.max(1, cacheIn)) }) : t('us.totalOnly')) : t('us.noTokens')),
      kpi(t('us.requests'), NF.format(T.requests), t('us.requestsSub')),
      kpi(t('us.tasks'), NF.format(T.tasks), T.tasks ? t('us.tasksSub', { pct: pct(T.ok / T.tasks), time: dur(T.secs) }) : t('us.noTasks'))),
    u.unpriced.length ? h('div', { class: 'card warnbox' }, t('us.unpriced', { list: u.unpriced.join(', ') }), ' ', h('a', { href: '#/settings' }, t('us.setPrice'))) : null,
    h('section', { class: 'card mt' }, h('div', { class: 'card-head' }, h('h2', {}, t('us.chart.' + metric), h('small', {}, row ? t('us.byTool') : t('us.byModel'))), metricSeg), chartBox),
    h('div', { class: 'grid g2 mt' },
      card(row ? t('us.viaTitle', { m: row.label }) : t('us.shareModels'), t('us.m.' + metric), row
        ? hbars(viaRows.filter(x => x[metric] > 0).map(x => ({ label: SRC(x.key).label, value: x[metric], color: SRC(x.key).color })), METRIC[metric].fmt)
        : modelBars(u.models, metric)),
      card(t('ov.tokenMix'), row ? row.label : t('us.allModels'), T.tokens && cacheIn + T.out ? stackLine(mixParts) : h('div', { class: 'empty' }, t('us.noSplit')))),
    h('div', { class: 'grid mt' }, card(t('us.models'), t('us.modelsSub'), table([
      { key: 'label', label: t('col.model'), fmt: (v, r) => h('span', { class: 'pill' }, h('i', { class: 'sw', style: `background:${mcolorId(r.key)}` }), v) },
      { key: 'via', label: t('us.via'), nosort: true, fmt: (_, r) => viaList(r) },
      { key: 'requests', label: t('us.requests'), num: true, fmt: v => (v ? NF.format(v) : '–') },
      { key: 'tasks', label: t('us.tasks'), num: true, fmt: (v, r) => (v ? [NF.format(v), h('span', { class: 'note' }, ` · ${pct(r.ok / v)}`)] : '–') },
      { key: 'in', label: t('col.in'), num: true, fmt: v => (v ? tok(v) : '–') },
      { key: 'out', label: t('col.out'), num: true, fmt: v => (v ? tok(v) : '–') },
      { key: 'cr', label: t('col.cr'), num: true, fmt: v => (v ? tok(v) : '–') },
      { key: 'tokens', label: t('col.tokens'), num: true, fmt: v => (v ? tok(v) : '–') },
      { key: 'cost', label: t('col.cost'), num: true, fmt: costCell },
      { key: 'secs', label: t('us.time'), num: true, fmt: v => (v ? dur(v) : '–') },
    ], row ? [row] : u.models, { sort: metric === 'tasks' ? 'tasks' : metric, empty: t('us.empty'), onRow: r => { state.usModel = state.usModel === r.key ? '' : r.key; route(); } }))),
    u.tokenless.length && !row ? h('p', { class: 'note' }, t('us.tokenless', { list: u.tokenless.map(x => SRC(x).label).join(', ') })) : null,
    h('div', { class: 'grid g2 mt' },
      card(t('us.tools'), t('us.toolsSub'), table([
        { key: 'key', label: t('us.via'), fmt: v => h('span', { class: 'pill' }, h('i', { class: 'sw', style: `background:${SRC(v).color}` }), SRC(v).label) },
        { key: 'tokens', label: t('col.tokens'), num: true, fmt: v => (v ? tok(v) : '–') },
        { key: 'tasks', label: t('us.tasks'), num: true, fmt: v => (v ? NF.format(v) : '–') },
        { key: 'cost', label: t('col.cost'), num: true, fmt: costCell },
      ], viaRows, { sort: metric === 'tasks' ? 'tasks' : metric, empty: t('us.empty') })),
      card(t('cl.projects'), row ? t('us.projectsAllModels') : null, table([
        { key: 'key', label: t('col.project') },
        { key: 'tokens', label: t('col.tokens'), num: true, fmt: v => (v ? tok(v) : '–') },
        { key: 'tasks', label: t('us.tasks'), num: true, fmt: v => (v ? NF.format(v) : '–') },
        { key: 'cost', label: t('col.cost'), num: true, fmt: costCell },
      ], u.projects, { sort: metric === 'tasks' ? 'tasks' : metric, limit: 30, empty: t('us.empty') }))),
    h('div', { class: 'grid mt' }, card(t('cl.sessions'), t('us.sessionsSub', { n: NF.format(sessions.length) }), table([
      { key: 'last', label: t('col.last'), fmt: v => dt(v), sortv: r => r.last },
      { key: 'models', label: t('col.models'), nosort: true, fmt: v => v.join(', ') },
      { key: 'source', label: t('us.via'), fmt: v => h('span', { class: 'via' }, SRC(v).label) },
      { key: 'project', label: t('col.project') },
      { key: 'requests', label: t('us.requests'), num: true, fmt: v => NF.format(v) },
      { key: 'tokens', label: t('col.tokens'), num: true, fmt: v => tok(v) },
      { key: 'cost', label: t('col.cost'), num: true, fmt: (v, r) => (r.source === 'claude' || v ? usd(v) : '–') },
    ], sessions, { sort: 'cost', limit: 50, empty: t('us.empty') }))),
  ));
  usageChart(chartBox, u, metric, sel);
}

function runsChart(el, runs, n) {
  const days = lastDays(n), byDay = {};
  for (const r of runs) { const d = localDay(r.t); const o = byDay[d] || (byDay[d] = {}); o[r.worker] = (o[r.worker] || 0) + 1; }
  stackedBars(el, {
    labels: days, height: 180, series: WK_ORDER.map(id => ({ key: id, label: WK[id].label, color: WK[id].color })),
    data: (i, k) => (byDay[days[i]] || {})[k] || 0, fmt: v => `${NF.format(v)} ${t('col.runs').toLowerCase()}`, axisFmt: v => NF.format(v), xfmt: dayLabel, xtitle: dayTitle, aria: t('wk.daily'),
  });
}

async function pageWorkers() {
  const seq = routeSeq;
  const [ws, runsR] = await Promise.all([loadWorkers(), api('/api/runs?limit=5000')]);
  if (seq !== routeSeq) return;
  const runs = runsR.runs, since = Date.now() / 1000 - 30 * 86400;
  const order = w => (w.enabled && w.available ? 0 : w.available ? 1 : 2);
  const sorted = [...ws].sort((a, b) => order(a) - order(b));
  const stateOf = w => !w.available ? (w.kind === 'endpoint' ? t('wk.notConfigured') : t('wk.missing')) : !w.enabled ? t('wk.disabled') : t('wk.ready');
  const dotOf = w => (w.available && w.enabled ? 'on' : 'off');

  const card = w => {
    const mine = runs.filter(r => r.worker === w.id && r.t >= since), ok = mine.filter(r => r.rc === 0).length;
    const msgEl = h('span', { role: 'status' });
    const dl = 'dl-w-' + w.id;
    const modelIn = h('input', { type: 'text', value: w.model, placeholder: w.defaultModel || t('wk.auto'), list: dl, autocomplete: 'off', spellcheck: 'false', 'aria-label': t('st.model') });
    const goodIn = h('input', { type: 'text', value: w.goodAt, 'aria-label': t('wk.goodAt') });
    const say = (ok2, text) => { msgEl.className = ok2 ? 'msg-ok' : 'msg-err'; msgEl.textContent = text; };
    const loadModels = async () => {
      msgEl.className = 'note'; msgEl.textContent = t('st.testing');
      const r = await api('/api/workers/models?id=' + encodeURIComponent(w.id));
      $('#' + dl)?.replaceChildren(...(r.models || []).map(v => h('option', { value: v })));
      if (r.ok) say(true, t('st.modelsLoaded', { n: r.models.length })); else say(false, t('st.test.' + (r.code || 'http_error'), { status: r.status, message: r.message || '', ms: r.ms }));
    };
    const save = async extra => { const r = await post('/api/workers/save', { id: w.id, model: modelIn.value, goodAt: goodIn.value, ...extra }); say(r.ok, r.ok ? t('common.saved') : fmtErrors(r.errors)); return r; };
    const epFields = w.kind === 'endpoint' ? endpointForm(w, () => route()) : null;
    const pool = (w.pool || []).map(p => ({ model: p.model, weight: p.weight, prev: p.weight || 10 })), poolBox = h('div', { class: 'pool' });
    const used = {}; for (const r of mine) used[r.model] = (used[r.model] || 0) + 1;
    const poolIn = h('input', { type: 'text', list: dl, placeholder: t('wk.poolNew'), autocomplete: 'off', spellcheck: 'false', 'aria-label': t('wk.poolNew'), style: 'width:220px' });
    const poolAdd = () => { const m = poolIn.value.trim(); if (!m || pool.some(p => p.model === m)) return; pool.push({ model: m, weight: 10, prev: 10 }); poolIn.value = ''; drawPool(); };
    const poolSave = async () => { const r = await post('/api/workers/save', { id: w.id, pool: pool.map(p => ({ model: p.model, weight: p.weight })) }); say(r.ok, r.ok ? t('common.saved') : fmtErrors(r.errors)); if (r.ok) route(); };
    const drawPool = () => {
      const upds = [], refresh = () => { const tot = pool.reduce((a, p) => a + (p.weight > 0 ? p.weight : 0), 0); upds.forEach(u => u(tot)); };
      const rows = pool.map(p => {
        const sw = h('input', { type: 'checkbox', checked: p.weight > 0, 'aria-label': t('wk.poolOn'), onchange: e => { p.weight = e.target.checked ? p.prev || 10 : 0; num.value = p.weight; refresh(); } });
        const num = h('input', { type: 'number', min: 0, max: 100, step: 1, value: p.weight, style: 'width:70px;flex:none', 'aria-label': t('wk.poolWeight'), oninput: e => { p.weight = Math.max(0, Math.min(100, Math.round(+e.target.value) || 0)); if (p.weight > 0) p.prev = p.weight; refresh(); } });
        const share = h('span', { class: 'note' }), actual = h('span', { class: 'note' }, `${t('wk.poolActual')}: ${mine.length ? pct((used[p.model] || 0) / mine.length) : '–'}`);
        upds.push(tot => { sw.checked = p.weight > 0; share.textContent = p.weight > 0 && tot ? `${pct(p.weight / tot)} ${t('wk.poolShare')}` : '–'; });
        return h('div', { class: 'line' }, h('span', { class: 'mono' }, p.model),
          h('label', { class: 'switch', title: t('wk.poolOn') }, sw, h('span', {})), num, share, actual,
          h('button', { type: 'button', class: 'btn', 'aria-label': t('wk.poolRemove'), title: t('wk.poolRemove'), onclick: () => { pool.splice(pool.indexOf(p), 1); drawPool(); } }, '×'));
      });
      poolBox.replaceChildren(...rows);
      refresh();
    };
    drawPool();
    return h('section', { class: 'card wcard' + (w.enabled && w.available ? '' : ' dim') },
      h('div', { class: 'top' },
        h('div', { class: 'av', style: `background:${(WK[w.id] || {}).color || 'var(--sx)'}`, 'aria-hidden': 'true' }, w.label[0]),
        h('div', { class: 'grow' }, h('b', {}, w.label, ' ', h('span', { class: 'pill tiny' }, t('wk.kind.' + w.kind))), h('div', { class: 'note' }, w.via, w.version ? ` · ${w.version}` : '')),
        h('span', { class: 'pill box st' }, h('span', { class: 'dot ' + dotOf(w) }), stateOf(w)),
        h('label', { class: 'switch', title: t('wk.enabled') }, h('input', { type: 'checkbox', checked: w.enabled, 'aria-label': t('wk.enabled'), onchange: async e => { const r = await save({ enabled: e.target.checked }); if (r.ok) route(); } }), h('span', {}))),
      h('datalist', { id: dl }),
      h('div', { class: 'form compact' },
        h('label', {}, t('st.model')), h('div', { class: 'row' }, modelIn, w.listsModels ? h('button', { type: 'button', class: 'btn', onclick: loadModels }, t('st.loadModels')) : null),
        h('label', {}, t('wk.goodAt')), goodIn),
      h('details', { class: 'pool-wrap', open: pool.length > 0 }, h('summary', {}, t('wk.pool'), pool.length ? h('span', { class: 'pill tiny' }, NF.format(pool.filter(p => p.weight > 0).length)) : null),
        h('div', { class: 'note' }, t('wk.poolHint')), poolBox,
        h('div', { class: 'line' }, poolIn, h('button', { type: 'button', class: 'btn', onclick: poolAdd }, t('wk.poolAdd')), h('button', { type: 'button', class: 'btn', onclick: poolSave }, t('wk.poolSave')))),
      epFields,
      w.notes ? h('div', { class: 'note' }, w.notes) : null,
      !w.available && w.install ? h('div', { class: 'note' }, t('wk.install') + ': ', h('code', { class: 'mono' }, w.install)) : null,
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => save({}) }, t('common.save')), msgEl,
        h('span', { class: 'note grow-r' }, mine.length ? `${NF.format(mine.length)} ${t('col.runs').toLowerCase()} · ${pct(ok / mine.length)} · ${dur(mine.reduce((a, r) => a + (r.secs || 0), 0) / mine.length)}` : t('wk.noRuns'))));
  };

  const byModel = {};
  for (const r of runs.filter(r => r.t >= since)) { const k = r.worker + '|' + r.model; const o = byModel[k] || (byModel[k] = { worker: r.worker, model: r.model, runs: 0, ok: 0, secs: 0 }); o.runs++; o.ok += r.rc === 0 ? 1 : 0; o.secs += r.secs || 0; }
  main.replaceChildren(h('div', {},
    pageHead(t('wk.title'), t('wk.sub'), (() => {
      const msg = h('span', { class: 'note', role: 'status' });
      // After installing a CLI: look again now instead of waiting for the next minute.
      const b = h('button', { class: 'btn', title: t('wk.recheckTip'), onclick: async () => {
        b.disabled = true; msg.textContent = t('st.testing');
        const r = await post('/api/workers/recheck');
        if (r.ok) { setWorkers(r.workers); route(); } else { b.disabled = false; msg.textContent = r.error || 'error'; }
      } }, t('wk.recheck'));
      return h('span', { class: 'actions' }, msg, b);
    })()),
    h('div', { class: 'grid g2' }, sorted.map(card), h('section', { class: 'card wcard add' }, h('h2', {}, t('ep.add'), h('small', {}, t('ep.addSub'))), endpointForm(null, () => route()))),
    h('div', { class: 'grid mt' }, card2(t('wk.daily'), t('wk.dailySub'), h('div', { class: 'chart', id: 'cRuns' }))),
    h('div', { class: 'grid mt' }, card2(t('wk.modelUse'), t('common.days', { n: 30 }), table([
      { key: 'model', label: t('col.model'), sortv: r => MN.label(r.model, r.worker), fmt: (v, r) => mpill(v, r.worker) },
      { key: 'runs', label: t('col.runs'), num: true }, { key: 'ok', label: t('col.success'), num: true, sortv: r => r.ok / r.runs, fmt: (_, r) => pct(r.ok / r.runs) },
      { key: 'secs', label: t('col.avg'), num: true, sortv: r => r.secs / r.runs, fmt: (_, r) => dur(r.secs / r.runs) },
    ], Object.values(byModel), { sort: 'runs' }))),
  ));
  runsChart($('#cRuns'), runs, 30);
}

// Endpoint editor: existing endpoint (w) or a new one (w = null).
function endpointForm(w, done) {
  const isNew = !w;
  const msgEl = h('span', { role: 'status' }), testEl = h('div', { class: 'note', role: 'status' });
  const f = {
    id: h('input', { type: 'text', value: w ? w.id : '', placeholder: 'ollama', autocomplete: 'off', spellcheck: 'false', disabled: !isNew, 'aria-label': 'ID' }),
    label: h('input', { type: 'text', value: w ? w.label : '', placeholder: 'Ollama', autocomplete: 'off', 'aria-label': t('ep.label') }),
    url: h('input', { type: 'url', value: w ? w.url || '' : '', placeholder: 'http://localhost:11434', 'aria-label': t('st.url') }),
    apiKey: h('input', { type: 'password', placeholder: w && w.has_apiKey ? t('st.secretSaved') : t('st.secretEmpty'), autocomplete: 'off', 'aria-label': t('st.apiKey') }),
    cfId: h('input', { type: 'password', placeholder: w && w.has_cfId ? t('st.secretSaved') : t('st.secretEmpty'), autocomplete: 'off', 'aria-label': t('st.cfId') }),
    cfSecret: h('input', { type: 'password', placeholder: w && w.has_cfSecret ? t('st.secretSaved') : t('st.secretEmpty'), autocomplete: 'off', 'aria-label': t('st.cfSecret') }),
    model: isNew ? h('input', { type: 'text', placeholder: t('wk.auto'), autocomplete: 'off', spellcheck: 'false', 'aria-label': t('st.model') }) : null,
  };
  const body = () => ({ id: f.id.value.trim(), label: f.label.value.trim(), url: f.url.value.trim(), apiKey: f.apiKey.value, cfId: f.cfId.value, cfSecret: f.cfSecret.value,
    model: isNew ? f.model.value.trim() : (w.model || ''), goodAt: isNew ? '' : (w.goodAt || '') });
  const say = (ok, text) => { msgEl.className = ok ? 'msg-ok' : 'msg-err'; msgEl.textContent = text; };
  const showTest = r => { testEl.className = r.ok ? 'msg-ok' : 'msg-err'; testEl.textContent = t('st.test.' + (r.code || (r.ok ? 'ok' : 'http_error')), { ms: r.ms, n: (r.models || []).length, status: r.status, message: r.message || '' }); };
  const save = async () => { const r = await post('/api/endpoints/save', body()); say(r.ok, r.ok ? t('common.saved') : fmtErrors(r.errors)); if (r.ok) setTimeout(done, 500); return r; };
  return h('div', { class: 'epform' },
    h('div', { class: 'form compact' },
      isNew ? [h('label', {}, 'ID'), f.id] : null,
      h('label', {}, t('ep.label')), f.label,
      h('label', {}, t('st.url')), f.url,
      h('label', {}, t('st.apiKey')), f.apiKey,
      h('label', {}, t('st.cfId')), f.cfId,
      h('label', {}, t('st.cfSecret')), f.cfSecret,
      isNew ? [h('label', {}, t('st.model')), f.model] : null),
    h('div', { class: 'note' }, t('st.secretHint')),
    h('div', { class: 'actions' },
      h('button', { class: isNew ? 'btn primary' : 'btn', onclick: save }, isNew ? t('ep.addBtn') : t('ep.saveEp')),
      !isNew ? h('button', { class: 'btn', onclick: async () => { testEl.className = 'note'; testEl.textContent = t('st.testing'); showTest(await post('/api/endpoints/test', { id: w.id })); } }, t('st.test')) : null,
      !isNew ? h('button', { class: 'btn danger', onclick: async () => { if (confirmDelete(w.id)) { await post('/api/endpoints/delete', { id: w.id }); done(); } } }, t('ep.delete')) : null,
      msgEl),
    testEl);
}
// two-step delete without a browser dialog: first click arms, second click (within 4 s) confirms
const armed = new Map();
function confirmDelete(id) {
  const now = Date.now();
  if (armed.get(id) > now) { armed.delete(id); return true; }
  armed.set(id, now + 4000);
  const tip = h('div', { class: 'toast' }, t('ep.confirm'));
  document.body.append(tip); setTimeout(() => tip.remove(), 4000);
  return false;
}

async function pageTasks() {
  const seq = routeSeq;
  const [{ runs, active = [] }] = await Promise.all([api('/api/runs?limit=5000'), loadWorkers()]);
  if (seq !== routeSeq) return;
  const box = h('div', {}), since = state.taskDays ? Date.now() / 1000 - state.taskDays * 86400 : 0;
  // older records without task text only show under "All"
  const inRange = runs.filter(r => state.taskDays ? !r.legacy && r.t >= since : true);
  const draw = () => {
    const q = state.taskQuery.toLowerCase();
    const rows = inRange.filter(r => (!state.taskModel || MN.canon(r.model, r.worker).id === state.taskModel) &&
      (!state.taskStatus || (state.taskStatus === 'ok' ? r.rc === 0 : r.rc !== 0)) &&
      (!q || `${r.task} ${r.report} ${r.project} ${r.model}`.toLowerCase().includes(q)));
    box.replaceChildren(table([
      { key: 't', label: t('col.time'), fmt: v => h('span', { class: 'nw' }, dt(v)) },
      { key: 'model', label: t('col.model'), sortv: r => MN.label(r.model, r.worker), fmt: (v, r) => h('span', { class: 'nw' }, mpill(v, r.worker)) },
      { key: 'project', label: t('col.project'), fmt: v => h('span', { class: 'nw' }, v || '–') },
      { key: 'task', label: t('col.task'), nosort: true, fmt: (v, r) => h('div', { class: 'clamp' }, v || (r.legacy ? t('tk.legacy') : '–')) },
      { key: 'rc', label: t('col.status'), fmt: (_, r) => status(r) },
      { key: 'secs', label: t('col.duration'), num: true, fmt: v => h('span', { class: 'nw' }, dur(v)) },
    ], rows, { sort: 't', onRow: openRun, empty: inRange.length ? t('tk.empty') : runs.length ? h('span', {}, t('tk.emptyRange'), ' ', h('button', { class: 'btn', onclick: () => { state.taskDays = 0; route(); } }, t('tk.showAll'))) : t('ov.noTasks') }));
  };
  const modelOpts = [...new Map(inRange.map(r => { const c = MN.canon(r.model, r.worker); return [c.id, c.label]; })).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const wsel = h('select', { 'aria-label': t('col.model'), onchange: e => { state.taskModel = e.target.value; draw(); } }, h('option', { value: '' }, t('tk.allModels')), modelOpts.map(([id, label]) => h('option', { value: id, selected: state.taskModel === id ? true : null }, label)));
  const ssel = h('select', { 'aria-label': t('col.status'), onchange: e => { state.taskStatus = e.target.value; draw(); } }, h('option', { value: '' }, t('tk.allStatus')), h('option', { value: 'ok', selected: state.taskStatus === 'ok' ? true : null }, t('tk.ok')), h('option', { value: 'fail', selected: state.taskStatus === 'fail' ? true : null }, t('tk.fail')));
  const search = h('input', { type: 'search', placeholder: t('tk.search'), value: state.taskQuery, 'aria-label': t('tk.search'), oninput: e => { state.taskQuery = e.target.value; draw(); } });
  main.replaceChildren(h('div', {},
    pageHead(t('tk.title'), t('tk.subRange', { n: NF.format(inRange.length), total: NF.format(runs.length) }), seg(RANGES(), state.taskDays, v => { state.taskDays = v; route(); }), search, wsel, ssel),
    nowCard(active),
    h('section', { class: 'card' }, box)));
  draw();
}

async function pageOffice() {
  const seq = routeSeq;
  let st = await api('/api/office');
  if (seq !== routeSeq) return;
  const frameBox = h('div', { class: 'office' });
  const info = h('div', { class: 'bar' });
  const paint = () => {
    info.replaceChildren(...real([
      h('span', { class: 'dot ' + (st.running ? 'on' : 'off') }), st.running ? t('of.running', { port: st.port }) : t('of.stopped'),
      st.installed ? (st.running ? h('button', { class: 'btn', onclick: () => act('stop') }, t('of.stop')) : h('button', { class: 'btn primary', onclick: () => act('start') }, t('of.start'))) : null,
      st.running ? h('a', { class: 'btn', href: st.url, target: '_blank', rel: 'noopener' }, t('of.newTab')) : null,
      st.running && !st.hooksInstalled && st.approveUrl ? h('span', { class: 'note' }, t('of.hooksMissing'), h('a', { href: st.approveUrl, target: '_blank', rel: 'noopener' }, t('of.approve'))) : null,
      st.hooksInstalled ? h('span', { class: 'note' }, t('of.hooksOk')) : null]));
    if (!st.installed) frameBox.replaceChildren(h('div', { class: 'ph-off' }, h('div', {}, h('p', {}, t('of.notInstalled')), h('code', {}, 'npm install -g pixel-agents'))));
    else if (st.running) frameBox.replaceChildren(h('iframe', { src: st.url, title: 'Pixel Agents' }));
    else frameBox.replaceChildren(h('div', { class: 'ph-off' }, h('div', {}, h('p', {}, t('of.closed')), h('button', { class: 'btn primary', onclick: () => act('start') }, t('of.startBig')))));
  };
  const act = async what => {
    frameBox.replaceChildren(h('div', { class: 'ph-off' }, what === 'start' ? t('of.starting') : t('of.stopping')));
    st = await post('/api/office/' + what);
    paint();
  };
  main.replaceChildren(h('div', {}, pageHead(t('of.title'), t('of.sub')), info, frameBox));
  paint();
  if (st.installed && !st.running) act('start'); // opening the page is the "click to run"
}

// ───────────── Claude accounts (lib/accounts.js) and the account bridge (lib/integrations.js) ─────────────
const whenMs = ms => {
  if (!ms) return '–';
  const d = new Date(ms), today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString(LOCALE, today ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};
const planLabel = p => ({ claude_pro: 'Pro', claude_max: 'Max', claude_max_5x: 'Max 5×', claude_max_20x: 'Max 20×', claude_team: 'Team', claude_enterprise: 'Enterprise' }[p] || (p ? String(p).replace(/^claude_/, '') : ''));
function usageMeter(label, w, thr) {
  const has = w && typeof w.pct === 'number';
  const v = has ? Math.max(0, Math.min(100, w.pct)) : 0;
  const cls = !has ? '' : v >= thr ? ' over' : v >= 75 ? ' warn' : '';
  return h('div', { class: 'umeter' },
    h('div', { class: 'umeter-l' }, h('span', {}, label), h('b', { class: 'num' }, has ? `${Math.round(w.pct)}%` : '–')),
    h('div', { class: 'meter' + cls, role: 'meter', 'aria-label': label, 'aria-valuenow': Math.round(v), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${v}%` })),
    h('div', { class: 'note' }, has && w.resetsAt ? t('ac.resets', { t: whenMs(w.resetsAt) }) : ''));
}
// Small card on Overview: each account's 5-hour and weekly use.
function accountsMini(st) {
  return h('section', { class: 'card' }, h('h2', {}, t('ac.title'), h('small', {}, h('a', { href: '#/accounts' }, t('acp.manage')))),
    h('div', { class: 'acc-mini' }, st.accounts.map(a => h('div', { class: 'acc-mini-row' + (a.active ? ' on' : '') },
      h('div', { class: 'acc-mini-name' }, h('b', {}, a.name), a.active ? h('span', { class: 'badge on' }, t('acp.inUse')) : null, a.blockedUntil ? h('span', { class: 'badge bad' }, t('acp.limited')) : null),
      usageMeter(t('ac.h5'), a.usage && a.usage.five_hour, st.threshold),
      usageMeter(t('ac.week'), a.usage && a.usage.seven_day, st.threshold)))));
}

async function pageAccounts() {
  const seq = routeSeq;
  const [st0, set] = await Promise.all([api('/api/accounts'), api('/api/settings')]);
  if (seq !== routeSeq) return;
  let st = st0;
  const c = set.conductor;
  const aMsg = h('span', { role: 'status' });
  const say = (ok, text) => { aMsg.className = ok ? 'msg-ok' : 'msg-err'; aMsg.textContent = text; };
  const save = async body => { const r = await post('/api/settings', body); say(r.ok, r.ok ? t('common.saved') : fmtErrors(r.errors)); return r; };
  const cards = h('div', { class: 'grid g2' });
  const logBox = h('div', {});
  const bridgeBox = h('div', {}, h('div', { class: 'note' }, t('acp.bridgeLoading')));

  const paint = () => {
    if (!st.accounts.length) {
      cards.replaceChildren(h('section', { class: 'card' }, h('h2', {}, t('ac.title')), h('div', { class: 'note' }, t('ac.empty')), h('pre', { class: 'mono out' }, 'claude-account add main\nclaude-account login second')));
      logBox.replaceChildren();
      return;
    }
    cards.replaceChildren(...st.accounts.map(a => {
      const act = async (url, okText, e) => {
        e.target.disabled = true;
        const r = await post(url, { name: a.name });
        say(r.ok, r.ok ? okText : (r.error || t('common.error')));
        if (r.ok) { st = r; paint(); loadBridge(false); } else e.target.disabled = false;
      };
      return h('section', { class: 'card acc' + (a.active ? ' on' : '') },
        h('div', { class: 'acc-top' },
          h('div', { class: 'av', 'aria-hidden': 'true' }, a.name.slice(0, 1).toUpperCase()),
          h('div', { class: 'grow' },
            h('div', { class: 'acc-name' }, h('b', {}, a.name),
              a.active ? h('span', { class: 'badge on' }, t('acp.inUse')) : null,
              a.primary && st.accounts.length > 1 ? h('span', { class: 'badge' }, t('ac.main')) : null,
              planLabel(a.plan) ? h('span', { class: 'badge plain' }, planLabel(a.plan)) : null),
            h('div', { class: 'note clamp1' }, a.email || '')),
          a.blockedUntil ? h('span', { class: 'badge bad' }, t('ac.limited', { t: whenMs(a.blockedUntil) })) : h('span', { class: 'badge good' }, t('ac.free'))),
        h('div', { class: 'acc-meters' }, usageMeter(t('ac.h5'), a.usage && a.usage.five_hour, st.threshold), usageMeter(t('ac.week'), a.usage && a.usage.seven_day, st.threshold)),
        a.lastError ? h('div', { class: 'msg-err small' }, a.lastError) : null,
        h('div', { class: 'acc-foot' },
          h('span', { class: 'note' }, a.usage && a.usage.checkedAt ? t('acp.checked', { ago: rel(a.usage.checkedAt / 1000) }) : t('acp.notChecked')),
          h('span', { class: 'grow' }),
          !a.primary && st.accounts.length > 1 ? h('button', { class: 'btn', onclick: e => act('/api/accounts/primary', t('ac.mainSet', { n: a.name }), e) }, t('ac.makeMain')) : null,
          a.active ? null : h('button', { class: 'btn primary', onclick: e => act('/api/accounts/use', t('ac.switched', { n: a.name }), e) }, t('ac.use'))));
    }));
    const log = (st.log || []).slice(-8).reverse();
    logBox.replaceChildren(log.length
      ? h('ol', { class: 'timeline' }, log.map(l => h('li', {}, h('span', { class: 'num note' }, whenMs(l.t)), h('span', {}, h('b', {}, l.from || '?'), ' → ', h('b', {}, l.to)), h('span', { class: 'pill box tiny' }, t('acp.reason.' + l.reason) === 'acp.reason.' + l.reason ? l.reason : t('acp.reason.' + l.reason)))))
      : h('div', { class: 'empty' }, t('acp.noSwitches')));
  };

  const loadBridge = async refresh => {
    bridgeBox.replaceChildren(h('div', { class: 'note' }, refresh ? t('acp.bridgeChecking') : t('acp.bridgeLoading')));
    let b;
    try { b = await api('/api/bridge' + (refresh ? '?refresh=1' : '')); } catch (e) { bridgeBox.replaceChildren(h('div', { class: 'msg-err' }, String(e.message || e))); return; }
    if (b.off) { bridgeBox.replaceChildren(h('div', { class: 'empty' }, t('acp.bridgeOff'))); return; }
    if (st.accounts.length < 2) { bridgeBox.replaceChildren(h('div', { class: 'empty' }, t('acp.bridgeNeedTwo'))); return; }
    const rows = st.accounts.map(a => {
      const conns = b.connectors.filter(x => x.account === a.name);
      const br = (b.browsers || []).find(x => x.account === a.name);
      return h('tr', {},
        h('td', {}, h('b', {}, a.name), a.name === b.active ? h('div', { class: 'note' }, t('acp.inUse')) : null),
        h('td', {}, a.name === b.active ? h('span', { class: 'note' }, t('acp.ownConnectors')) : conns.length
          ? h('div', { class: 'conn' }, conns.map(x => h('span', { class: 'pill box' }, x.name, h('span', { class: 'note' }, ` ${x.tools}`))))
          : h('span', { class: 'note' }, t('acp.noConnectors'))),
        h('td', {}, b.chromeOff ? h('span', { class: 'note' }, t('acp.chromeOff')) : br
          ? h('span', {}, h('span', { class: 'dot on' }), ' ', t('acp.browserOn', { n: br.browsers }), h('div', { class: 'note' }, h('code', { class: 'mono' }, `${a.name}_chrome__*`)))
          : h('span', {}, h('span', { class: 'dot' }), ' ', h('span', { class: 'note' }, t('acp.browserOff')))));
    });
    bridgeBox.replaceChildren(...real([
      h('div', { class: 'tw' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, t('ac.account')), h('th', {}, t('acp.connectors')), h('th', {}, t('acp.browser')))), h('tbody', {}, rows))),
      b.errors && b.errors.length ? h('ul', { class: 'issues' }, b.errors.map(e => h('li', {}, e))) : null,
      h('div', { class: 'actions' }, h('span', { class: 'note' }, t('acp.toolsLine', { n: NF.format(b.tools || 0), ago: b.at ? rel(b.at / 1000) : '–' })), h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: e => { e.target.disabled = true; loadBridge(true); } }, t('acp.checkNow')))]));
  };

  const tg = (id, key, label, hint, def = '1') => [h('label', { for: id }, label),
    h('div', {}, h('label', { class: 'switch' }, h('input', { id, type: 'checkbox', checked: (c[key] || def) === '1', onchange: async e => { await save({ conductor: { [key]: e.target.checked ? '1' : '0' } }); if (/CONNECTORS|CHROME/.test(key)) loadBridge(false); } }), h('span', {}))),
    h('div', { class: 'hint' }, hint)];
  const refreshBtn = h('button', { class: 'btn', onclick: async e => {
    e.target.disabled = true; aMsg.className = 'note'; aMsg.textContent = t('ac.refreshing');
    try { st = await api('/api/accounts?refresh=1'); paint(); aMsg.textContent = ''; } catch (err) { say(false, String(err.message || err)); }
    e.target.disabled = false;
  } }, t('ac.refresh'));

  main.replaceChildren(h('div', {},
    pageHead(t('acp.title'), t('acp.sub'), aMsg, refreshBtn),
    cards,
    h('section', { class: 'card mt' }, h('h2', {}, t('acp.bridge'), h('small', {}, t('acp.bridgeSub'))), bridgeBox),
    h('div', { class: 'grid g2 mt' },
      card(t('acp.howTitle'), null, h('ol', { class: 'how' },
        h('li', {}, t('acp.how1')), h('li', {}, t('acp.how2')), h('li', {}, t('acp.how3')))),
      card(t('ac.log'), null, logBox)),
    h('section', { class: 'card mt' }, h('h2', {}, t('acp.settings')), h('div', { class: 'form' },
      tg('acOn', 'CONDUCTOR_ACCOUNTS', t('ac.auto'), t('ac.autoHint')),
      tg('acRet', 'CONDUCTOR_ACCOUNT_RETURN', t('ac.return'), t('ac.returnHint')),
      tg('acBridge', 'CONDUCTOR_ACCOUNT_CONNECTORS', t('ac.bridge'), t('ac.bridgeHint')),
      tg('acChrome', 'CONDUCTOR_ACCOUNT_CHROME', t('ac.chrome'), t('ac.chromeHint')),
      h('label', { for: 'acThr' }, t('ac.threshold')),
      h('input', { id: 'acThr', type: 'number', min: 50, max: 100, value: c.CONDUCTOR_ACCOUNT_THRESHOLD, placeholder: '98', onchange: e => save({ conductor: { CONDUCTOR_ACCOUNT_THRESHOLD: e.target.value.trim() } }) }),
      h('div', { class: 'hint' }, t('ac.thresholdHint')))),
  ));
  paint();
  loadBridge(false);
}

async function pageSettings() {
  const seq = routeSeq;
  const [set, hosts] = await Promise.all([api('/api/settings'), api('/api/hosts')]);
  if (seq !== routeSeq) return;
  const c = set.conductor;
  const msg = () => h('span', { role: 'status' });
  const say = (el, ok, text) => { el.className = ok ? 'msg-ok' : 'msg-err'; el.textContent = text; };
  const save = async (body, el) => { const r = await post('/api/settings', body); say(el, r.ok, r.ok ? t('common.saved') : fmtErrors(r.errors)); return r; };

  // orchestrator + host integrations
  const hMsg = msg(), hOut = h('pre', { class: 'mono out', hidden: true });
  const orch = h('select', { id: 'orch', onchange: e => save({ conductor: { CONDUCTOR_ORCHESTRATOR: e.target.value === 'auto' ? '' : e.target.value } }, hMsg) },
    [['auto', t('or.auto')], ['claude', 'Claude Code'], ['codex', 'Codex']].map(([v, l]) => h('option', { value: v, selected: (c.CONDUCTOR_ORCHESTRATOR || 'auto') === v ? true : null }, l)));
  const hostRows = hosts.hosts.map(x => h('tr', {},
    h('td', {}, h('b', {}, x.name)),
    h('td', {}, x.cli ? '✓ ' + t('or.cli') : '✗ ' + t('or.noCli')),
    h('td', {}, x.installed ? h('span', { class: 'ok' }, t('or.installed')) : h('span', { class: 'note' }, t('or.notInstalled'))),
    h('td', {}, x.cli && !x.installed ? h('button', { class: 'btn primary', onclick: async e => {
      e.target.disabled = true; hMsg.className = 'note'; hMsg.textContent = t('or.installing');
      const r = await post('/api/hosts/install', { host: x.id }); say(hMsg, r.ok, r.ok ? t('or.done') : t('or.failed'));
      hOut.hidden = false; hOut.textContent = r.output || ''; if (r.ok) setTimeout(route, 1500);
    } }, t('or.install')) : null)));
  const orchCard = card2(t('or.title'), t('or.sub'),
    h('div', { class: 'form' }, h('label', { for: 'orch' }, t('or.label')), orch, h('div', { class: 'hint' }, t('or.hint'))),
    h('div', { class: 'tw mt' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, t('or.host')), h('th', {}, 'CLI'), h('th', {}, 'Conductor'), h('th', {}))), h('tbody', {}, hostRows))),
    h('div', { class: 'note mt' }, t('or.codexNote')),
    h('div', { class: 'actions' }, hMsg), hOut);

  // general
  const gMsg = msg();
  const gForm = h('form', { class: 'form', onsubmit: async e => { e.preventDefault(); await save({ conductor: Object.fromEntries([...new FormData(e.target).entries()]) }, gMsg); } },
    h('label', { for: 'dg' }, t('st.delegation')), h('select', { id: 'dg', onchange: e => save({ conductor: { CONDUCTOR_DELEGATION: e.target.value } }, gMsg) },
      ['off', 'light', 'balanced', 'max'].map(v => h('option', { value: v, selected: (c.CONDUCTOR_DELEGATION || 'balanced') === v ? true : null }, t('st.dl.' + v)))),
    h('div', { class: 'hint' }, t('st.delegationHint')),
    h('label', { for: 'rp' }, t('st.report')), h('select', { id: 'rp', onchange: e => save({ conductor: { CONDUCTOR_REPORT: e.target.value } }, gMsg) },
      ['brief', 'full'].map(v => h('option', { value: v, selected: (c.CONDUCTOR_REPORT || 'brief') === v ? true : null }, t('st.rp.' + v)))),
    h('div', { class: 'hint' }, t('st.reportHint')),
    h('label', { for: 'to' }, t('st.timeout')), h('input', { id: 'to', type: 'number', name: 'CONDUCTOR_TIMEOUT', value: c.CONDUCTOR_TIMEOUT, placeholder: '900', min: 30, max: 7200 }),
    h('label', { for: 'ml' }, t('st.maxLines')), h('input', { id: 'ml', type: 'number', name: 'CONDUCTOR_MAX_LINES', value: c.CONDUCTOR_MAX_LINES, placeholder: '60', min: 10, max: 500 }),
    h('div', { class: 'hint' }, t('st.maxLinesHint')));

  // toggles
  const oMsg = msg();
  const tg = (name, label, hint, def) => [h('label', { for: name }, label),
    h('div', {}, h('label', { class: 'switch' }, h('input', { id: name, type: 'checkbox', checked: (c[name] || def) === '1', onchange: e => save({ conductor: { [name]: e.target.checked ? '1' : '0' } }, oMsg) }), h('span', {}))),
    hint ? h('div', { class: 'hint' }, hint) : null];
  const hideIn = h('input', { id: 'hide', type: 'text', value: c.CONDUCTOR_OFFICE_HIDE, placeholder: 'sessions,observer-sessions', onchange: e => save({ conductor: { CONDUCTOR_OFFICE_HIDE: e.target.value.trim() } }, oMsg) });
  const oForm = h('div', { class: 'form' },
    tg('CONDUCTOR_PIXEL', t('st.pixel'), t('st.pixelHint'), '1'),
    tg('CONDUCTOR_PANEL_AUTOSTART', t('st.panelAuto'), t('st.panelAutoHint'), '1'),
    tg('CONDUCTOR_OFFICE_AUTOSTART', t('st.officeAuto'), t('st.officeAutoHint'), '0'),
    h('label', { for: 'hide' }, t('st.hide')), hideIn, h('div', { class: 'hint' }, t('st.hideHint')));

  // budget
  const bMsg = msg();
  const bForm = h('form', { class: 'form', onsubmit: async e => { e.preventDefault(); await save({ conductor: Object.fromEntries([...new FormData(e.target).entries()]) }, bMsg); } },
    h('label', { for: 'bd' }, t('st.daily')), h('input', { id: 'bd', type: 'number', step: '0.01', min: 0, name: 'CONDUCTOR_BUDGET_DAILY', value: c.CONDUCTOR_BUDGET_DAILY, placeholder: t('st.none') }),
    h('label', { for: 'bm' }, t('st.monthly')), h('input', { id: 'bm', type: 'number', step: '0.01', min: 0, name: 'CONDUCTOR_BUDGET_MONTHLY', value: c.CONDUCTOR_BUDGET_MONTHLY, placeholder: t('st.none') }),
    h('div', { class: 'hint' }, t('st.budgetHint')));

  // pricing
  const pMsg = msg();
  const allModels = [...new Set([...Object.keys(set.pricing.defaults), ...Object.keys(set.pricing.overrides)])];
  const eff = m => set.pricing.overrides[m] || set.pricing.defaults[m] || { in: 0, out: 0, cr: 0 };
  const pTable = h('table', { class: 'ptable' },
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, t('col.model')), h('th', { class: 'n', scope: 'col' }, t('st.pIn')), h('th', { class: 'n', scope: 'col' }, t('st.pOut')), h('th', { class: 'n', scope: 'col' }, t('st.pCr')))),
    h('tbody', {}, allModels.map(m => h('tr', { 'data-model': m },
      h('td', {}, h('span', { class: 'pill' }, h('i', { class: 'sw', style: `background:${modelColor(m)}` }), modelName(m)), ' ', set.pricing.overrides[m] ? h('span', { class: 'note' }, t('st.custom')) : null),
      ['in', 'out', 'cr'].map(k => h('td', { class: 'n' }, h('input', { type: 'number', step: '0.001', min: 0, 'data-k': k, value: eff(m)[k], 'aria-label': `${modelName(m)} ${k}` })))))));
  const newModel = h('input', { type: 'text', placeholder: t('st.newModel'), style: 'width:260px', 'aria-label': t('st.newModel') });
  const savePricing = async () => {
    const out = {};
    for (const tr of pTable.querySelectorAll('tbody tr')) {
      const m = tr.dataset.model, v = {}; tr.querySelectorAll('input').forEach(i => { v[i.dataset.k] = +i.value; });
      const d = set.pricing.defaults[m];
      if (!d || d.in !== v.in || d.out !== v.out || d.cr !== v.cr) out[m] = v;
    }
    if (newModel.value.trim()) out[newModel.value.trim()] = { in: 0, out: 0, cr: 0 };
    const r = await save({ pricing: out }, pMsg); if (r.ok) setTimeout(route, 600);
  };

  // system
  const pathLabel = { state: t('path.state'), config: t('path.config'), projects: t('path.projects'), plugin: t('path.plugin') };
  const sys = h('div', { class: 'tw' }, h('table', {}, h('tbody', {}, Object.entries(set.paths).map(([k, v]) => h('tr', {}, h('td', {}, pathLabel[k] || k), h('td', { class: 'mono' }, v))))));
  const asoMsg = msg();
  const asoPath = h('input', { id: 'asoStatusPath', type: 'text', value: set.aso && set.aso.statusPath || '', placeholder: '~/Documents/projects/aso-analytics/data/status.json' });
  const asoDailyEnabled = h('input', { id: 'asoDailyEnabled', type: 'checkbox', checked: !set.aso || set.aso.dailyEnabled !== false });
  const asoDailyTime = h('input', { id: 'asoDailyTime', type: 'time', value: set.aso && set.aso.dailyTime || '09:30' });
  const asoDailyCommand = h('input', { id: 'asoDailyCommand', type: 'text', value: set.aso && set.aso.dailyCommand || '~/Documents/projects/aso-analytics/scripts/daily.sh' });
  const idxLine = h('span', { class: 'note' });
  // Update Conductor from here: the same commands as in a terminal, then the dashboard moves to the new version.
  const updOut = h('pre', { class: 'out', hidden: true });
  const updBtn = h('button', { class: 'btn primary', onclick: async () => {
    updBtn.disabled = true; updOut.hidden = false; updOut.textContent = t('st.updating');
    const r = await post('/api/update');
    updOut.textContent = (r.out || '') + '\n' + (r.ok ? (r.next ? t('st.updated', { v: r.next }) : t('st.upToDate', { v: r.version })) : (r.error || 'error'));
    if (r.ok && r.next) { const want = r.next; const tick = setInterval(async () => { try { const s = await api('/api/settings'); if (s.version === want) { clearInterval(tick); location.reload(); } } catch {} }, 2000); } else updBtn.disabled = false;
  } }, t('st.update'));
  api('/api/usage?days=1').then(u => { idxLine.textContent = u.indexing.running ? t('idx.running', u.indexing) : t('st.lastScan', { ago: u.indexing.lastScan ? rel(u.indexing.lastScan / 1000) : '–', n: u.indexing.total }); }).catch(() => {});

  main.replaceChildren(h('div', {},
    pageHead(t('st.title'), t('st.sub')),
    h('div', { class: 'grid' }, orchCard),
    h('div', { class: 'grid g2 mt' },
      card2(t('st.general'), t('st.workersLink'), gForm, h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => gForm.requestSubmit() }, t('common.save')), gMsg)),
      card2(t('st.budget'), t('st.budgetSub'), bForm, h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => bForm.requestSubmit() }, t('common.save')), bMsg))),
    h('div', { class: 'grid mt' }, card2(t('st.office'), null, oForm, h('div', { class: 'actions' }, oMsg))),
    h('div', { class: 'grid mt' }, card2(t('st.pricing'), t('st.pricingSub'), h('div', { class: 'tw' }, pTable),
      h('div', { class: 'actions' }, newModel, h('button', { class: 'btn primary', onclick: savePricing }, t('st.savePricing')),
        h('button', { class: 'btn', onclick: async () => { const r = await save({ pricing: {} }, pMsg); if (r.ok) setTimeout(route, 600); } }, t('st.reset')), pMsg))),
    h('div', { class: 'grid mt' }, card2(t('aso.setting'), null, h('div', { class: 'form' }, h('label', { for: 'asoStatusPath' }, t('aso.setting')), asoPath, h('div', { class: 'hint' }, t('aso.settingHint')),
      h('label', { for: 'asoDailyEnabled' }, t('aso.dailyEnabled')), asoDailyEnabled,
      h('label', { for: 'asoDailyTime' }, t('aso.dailyTime')), asoDailyTime,
      h('label', { for: 'asoDailyCommand' }, t('aso.dailyCommand')), asoDailyCommand),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: async () => { const r = await save({ aso: { statusPath: asoPath.value, dailyEnabled: asoDailyEnabled.checked, dailyTime: asoDailyTime.value, dailyCommand: asoDailyCommand.value } }, asoMsg); if (r.ok) setTimeout(route, 400); } }, t('common.save')), asoMsg))),
    h('div', { class: 'grid mt' }, card2(t('st.system'), t('st.version', { v: set.version }), sys, h('div', { class: 'actions' }, idxLine,
      h('button', { class: 'btn', onclick: async () => { await post('/api/rescan'); idxLine.textContent = t('st.rescanStarted'); } }, t('st.rescan')), updBtn), updOut)),
  ));
}

// ───────────── devices: continue a session on another computer (lib/sync.js) ─────────────
const fmtCode = c => `${String(c).slice(0, 3)} ${String(c).slice(3)}`;
const osName = p => ({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[p] || '');
const gitLine = g => (g ? real([g.branch || '?', g.head ? `@ ${g.head}` : null, g.dirty ? `· ${t('dv.dirty', { n: g.dirty })}` : null, g.ahead ? `· ↑${g.ahead}` : null, g.behind ? `· ↓${g.behind}` : null]).join(' ') : t('dv.noGit'));
const sameCode = (a, b) => !!(a && b && a.head && a.head === b.head && !a.dirty && !b.dirty);
function copyable(text) {
  const b = h('button', { class: 'btn tiny', onclick: async () => { try { await navigator.clipboard.writeText(text); b.textContent = t('dv.copied'); setTimeout(() => { b.textContent = t('dv.copy'); }, 1500); } catch {} } }, t('dv.copy'));
  return h('span', { class: 'copy' }, h('code', { class: 'mono' }, text), b);
}
const openProjects = new Set(); // device cards whose project list is open, kept across refreshes
const resumeCmd = s => `cd "${s.localRoot}" && claude --resume ${s.id}`;

async function pageDevices() {
  const seq = routeSeq;
  const [st0, set] = await Promise.all([api('/api/sync'), api('/api/settings')]);
  if (seq !== routeSeq) return;
  let st = st0;
  const c = set.conductor;
  const msg = h('span', { role: 'status' });
  const say = (ok, text) => { msg.className = ok ? 'msg-ok' : 'msg-err'; msg.textContent = text || ''; };
  const body = h('div', {});
  const act = async (url, payload, e, okText) => {
    if (e && e.target) e.target.disabled = true;
    const r = await post(url, payload);
    say(r.ok, r.ok ? okText || '' : r.error || fmtErrors(r.errors));
    if (r.status) st = r.status;
    paint();
    return r;
  };
  const save = async (conductor, after) => { const r = await post('/api/settings', { conductor }); say(r.ok, r.ok ? t('common.saved') : fmtErrors(r.errors)); if (r.ok) { st = await api('/api/sync'); paint(); if (after) after(); } return r; };

  const intro = () => h('section', { class: 'card hero' },
    h('h2', {}, t('dv.introTitle')),
    h('ol', { class: 'how' }, h('li', {}, t('dv.step1')), h('li', {}, t('dv.step2')), h('li', {}, t('dv.step3'))),
    st.error ? h('div', { class: 'msg-err small' }, st.error) : null,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: e => { e.target.disabled = true; save({ CONDUCTOR_SYNC: '1' }); } }, t('dv.turnOn')), h('span', { class: 'note' }, t('dv.turnOnNote'))));

  const requests = () => real([
    st.requests.map(r => h('section', { class: 'card pairbox' },
      h('div', { class: 'pair-l' }, h('b', {}, t('dv.wantsPair', { n: r.name })), h('div', { class: 'note' }, r.addr), h('div', { class: 'note' }, t('dv.compareIn', { n: r.name }))),
      h('div', { class: 'code-big num', 'aria-label': t('dv.code') }, fmtCode(r.code)),
      h('div', { class: 'pair-r' }, h('button', { class: 'btn primary', onclick: e => act('/api/sync/accept', { id: r.id }, e, t('dv.paired', { n: r.name })) }, t('dv.accept')),
        h('button', { class: 'btn', onclick: e => act('/api/sync/reject', { id: r.id }, e) }, t('dv.reject'))))),
    st.outgoing.map(o => h('section', { class: 'card pairbox' },
      h('div', { class: 'pair-l' }, h('b', {}, t('dv.pairingWith', { n: o.name })), h('div', { class: 'note' }, t('dv.outgoingHint', { n: o.name }))),
      h('div', { class: 'code-big num', 'aria-label': t('dv.code') }, fmtCode(o.code)),
      h('div', { class: 'pair-r' }, h('button', { class: 'btn primary', onclick: e => act('/api/sync/confirm', { id: o.id }, e, t('dv.confirmed', { n: o.name })) }, t('dv.match')),
        h('button', { class: 'btn', onclick: e => act('/api/sync/reject', { id: o.id }, e) }, t('dv.cancel'))))),
  ]);

  const peerCard = p => {
    const state = p.waiting ? h('span', { class: 'badge' }, t('dv.waiting', { n: p.name }))
      : p.lastError ? h('span', { class: 'badge bad', title: p.lastError }, t('dv.unreachable'))
        : p.lastOk ? h('span', { class: 'badge good' }, t('dv.synced', { ago: rel(p.lastOk / 1000) })) : h('span', { class: 'badge plain' }, t('dv.connecting'));
    const linkRow = pr => {
      const inp = h('input', { type: 'text', placeholder: t('dv.folderPh'), 'aria-label': t('dv.linkFolder', { p: pr.label }), class: 'mono' });
      return h('div', { class: 'link-row' }, inp, h('button', { class: 'btn', onclick: e => act('/api/sync/link', { key: pr.key, root: inp.value }, e, t('dv.linked', { p: pr.label })) }, t('dv.link')));
    };
    const shared = p.projects.filter(x => x.localRoot), missing = p.projects.filter(x => !x.localRoot);
    return h('section', { class: 'card device' },
      h('div', { class: 'dev-top' },
        h('div', { class: 'av', 'aria-hidden': 'true' }, osName(p.platform) === 'Windows' ? '⊞' : osName(p.platform) === 'macOS' ? '⌘' : '▣'),
        h('div', { class: 'grow' }, h('div', { class: 'acc-name' }, h('span', { class: 'dot ' + (p.online ? 'on' : 'off'), title: p.online ? t('dv.online') : t('dv.offline') }), h('b', {}, p.name), osName(p.platform) ? h('span', { class: 'badge plain' }, osName(p.platform)) : null, state,
          p.remote ? h('span', { class: 'badge' + (p.remote === 'full' ? ' on' : ' plain'), title: t('dv.allowsTip', { n: p.name }) }, t('dv.allows', { l: t('dv.remote.' + p.remote) })) : null),
          h('div', { class: 'note' }, real([p.addr ? `${p.addr}:${p.port}` : t('dv.noAddr'), p.pulled ? t('dv.lastPull', { files: NF.format(p.pulled.files), lines: NF.format(p.pulled.lines), ago: rel(p.pulled.t / 1000) }) : null]).join(' · '))),
        h('button', { class: 'btn', onclick: e => act('/api/sync/now', {}, e, t('dv.syncedNow')) }, t('dv.syncNow')),
        h('button', { class: 'btn danger', onclick: e => act('/api/sync/unpair', { id: p.id }, e, t('dv.unpaired', { n: p.name })) }, t('dv.unpair'))),
      p.lastError && !p.waiting ? h('div', { class: 'msg-err small' }, p.lastError) : null,
      p.waiting ? h('div', { class: 'note' }, t('dv.waitingHint', { n: p.name })) : null,
      h('h3', {}, t('dv.continue')),
      p.sessions.length ? h('div', { class: 'tw' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, t('dv.session')), h('th', {}, t('col.project')), h('th', { class: 'n' }, t('dv.lastActive')), h('th', {}, t('dv.command')))),
        h('tbody', {}, p.sessions.map(s => h('tr', {},
          h('td', {}, h('div', { class: 'clamp1 sess-title', title: s.title || s.id }, s.title || h('span', { class: 'note mono' }, s.id.slice(0, 8))), s.synced ? null : h('div', { class: 'note' }, t('dv.syncing'))),
          h('td', {}, s.project),
          h('td', { class: 'n note' }, rel(s.mtime / 1000)),
          h('td', {}, copyable(resumeCmd(s)))))))) : h('div', { class: 'empty' }, p.lastOk ? t('dv.noSessions', { n: p.name, d: st.days }) : t('dv.notYet')),
      shared.length || missing.length ? h('details', { class: 'projects', open: openProjects.has(p.id) || (!p.sessions.length && missing.length) ? true : null, ontoggle: e => { if (e.target.open) openProjects.add(p.id); else openProjects.delete(p.id); } }, h('summary', {}, t('dv.projects', { n: shared.length, m: missing.length })),
        h('div', { class: 'tw' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, t('col.project')), h('th', {}, t('dv.there', { n: p.name })), h('th', {}, t('dv.here')), h('th', { class: 'n' }, t('dv.sessions')))),
          h('tbody', {}, p.projects.map(pr => h('tr', {},
            h('td', {}, h('b', {}, pr.label), h('div', { class: 'note mono clamp1', title: pr.remoteRoot }, pr.remoteRoot)),
            h('td', { class: 'mono small' }, gitLine(pr.remoteGit)),
            h('td', { class: 'small' }, pr.localRoot
              ? [h('div', { class: 'mono' }, gitLine(pr.localGit)), pr.remoteGit && pr.localGit && !sameCode(pr.remoteGit, pr.localGit) ? h('div', { class: 'note' }, t('dv.codeDiffers')) : null]
              : [h('div', { class: 'note' }, t('dv.notHere')), linkRow(pr)]),
            h('td', { class: 'n' }, NF.format(pr.sessions)))))))) : null);
  };

  const nearby = () => {
    const addr = h('input', { type: 'text', placeholder: '192.168.1.20', 'aria-label': t('dv.byAddr'), class: 'mono', style: 'max-width:200px' });
    return card(t('dv.nearby'), t('dv.nearbySub'),
      st.nearby.length ? h('div', { class: 'tw' }, h('table', {}, h('tbody', {}, st.nearby.map(n => h('tr', {},
        h('td', {}, h('span', { class: 'dot on' }), ' ', h('b', {}, n.name)), h('td', { class: 'note mono' }, `${n.addr}:${n.port}`),
        h('td', { class: 'n' }, h('button', { class: 'btn primary', onclick: e => act('/api/sync/pair', { id: n.id }, e) }, t('dv.pair')))))))) : h('div', { class: 'empty' }, t('dv.noneNearby')),
      h('div', { class: 'actions' }, h('label', { class: 'note' }, t('dv.byAddr')), addr, h('button', { class: 'btn', onclick: e => act('/api/sync/pair', { addr: addr.value.split(':')[0], port: addr.value.split(':')[1] }, e) }, t('dv.pair'))));
  };

  const thisOne = () => card(t('dv.thisComputer'), null,
    h('div', { class: 'kv' },
      h('span', { class: 'note' }, t('dv.name')), h('b', {}, st.name),
      h('span', { class: 'note' }, t('dv.address')), h('span', { class: 'mono' }, (st.addrs || []).map(a => `${a}:${st.port}`).join(', ') || '–'),
      h('span', { class: 'note' }, t('dv.window')), h('span', {}, t('dv.days', { n: st.days })),
      h('span', { class: 'note' }, t('dv.id')), h('span', { class: 'mono note' }, st.id || '–')));

  const paint = () => {
    if (editing() && body.contains(document.activeElement)) return;
    body.replaceChildren(...real(!st.on ? [intro()] : [
      requests(),
      st.peers.length ? st.peers.map(peerCard) : h('section', { class: 'card' }, h('h2', {}, t('dv.paired0')), h('div', { class: 'empty' }, t('dv.pairFirst'))),
      h('div', { class: 'grid g2 mt' }, nearby(), thisOne()),
      (st.remote && st.remote.recent || []).length ? h('div', { class: 'grid mt' }, card(t('dv.remoteLog'), t('dv.remoteLogSub', { l: t('dv.remote.' + st.remote.level) }),
        h('div', { class: 'tw' }, h('table', {}, h('tbody', {}, st.remote.recent.map(r => h('tr', {},
          h('td', { class: 'note num' }, rel(r.t / 1000)), h('td', {}, h('b', {}, r.peer)), h('td', {}, t('dv.op.' + r.op)),
          h('td', {}, h('code', { class: 'mono small clamp1', title: r.what }, r.what || '–'))))))))) : null,
    ]));
  };

  const tg = h('input', { id: 'syOn', type: 'checkbox', checked: c.CONDUCTOR_SYNC === '1', onchange: e => save({ CONDUCTOR_SYNC: e.target.checked ? '1' : '0' }) });
  main.replaceChildren(h('div', {},
    pageHead(t('dv.title'), t('dv.sub'), msg),
    body,
    h('div', { class: 'grid g2 mt' },
      h('section', { class: 'card' }, h('h2', {}, t('dv.settings')), h('div', { class: 'form' },
        h('label', { for: 'syOn' }, t('dv.on')), h('div', {}, h('label', { class: 'switch' }, tg, h('span', {}))), h('div', { class: 'hint' }, t('dv.onHint')),
        h('label', { for: 'syName' }, t('dv.name')), h('input', { id: 'syName', type: 'text', value: c.CONDUCTOR_SYNC_NAME, placeholder: st.name, maxlength: 32, onchange: e => save({ CONDUCTOR_SYNC_NAME: e.target.value.trim() }) }), h('div', { class: 'hint' }, t('dv.nameHint')),
        h('label', { for: 'syDays' }, t('dv.window')), h('input', { id: 'syDays', type: 'number', min: 1, max: 365, value: c.CONDUCTOR_SYNC_DAYS, placeholder: '14', onchange: e => save({ CONDUCTOR_SYNC_DAYS: e.target.value.trim() }) }), h('div', { class: 'hint' }, t('dv.windowHint')),
        h('label', { for: 'syRemote' }, t('dv.remote')),
        h('select', { id: 'syRemote', onchange: e => save({ CONDUCTOR_REMOTE: e.target.value }) }, ['off', 'read', 'full'].map(v => h('option', { value: v, selected: (c.CONDUCTOR_REMOTE || 'off') === v ? true : null }, t('dv.remote.' + v)))),
        h('div', { class: 'hint' }, t('dv.remoteHint')),
        h('label', { for: 'syPort' }, t('dv.port')), h('input', { id: 'syPort', type: 'number', min: 1024, max: 65535, value: c.CONDUCTOR_SYNC_PORT, placeholder: '4749', onchange: e => save({ CONDUCTOR_SYNC_PORT: e.target.value.trim() }) }), h('div', { class: 'hint' }, t('dv.portHint')))),
      card(t('dv.howTitle'), null, h('ul', { class: 'how' }, h('li', {}, t('dv.how1')), h('li', {}, t('dv.how2')), h('li', {}, t('dv.how3')), h('li', {}, t('dv.how4')), h('li', {}, t('dv.how5'))))),
  ));
  paint();
  // pairing requests and sync progress show up without a reload
  const tick = async () => {
    if (seq !== routeSeq || main.dataset.page !== 'devices') return;
    if (document.visibilityState === 'visible' && !dlg.open) { try { st = await api('/api/sync'); if (seq === routeSeq) paint(); } catch {} }
    setTimeout(tick, st.requests && st.requests.length || st.outgoing && st.outgoing.length ? 2000 : 5000);
  };
  setTimeout(tick, 3000);
}

// ───────────────────────── router & chrome ─────────────────────────
// ───────────── projects: every project on the user's computers ─────────────
// One card per project: what it is and where it stands (set here, or by Claude/Codex with
// conductor-project), where it lives, what is being done in it now, and the numbers of the
// services it is connected to (lib/integrations.js).
const pfName = x => { const v = t('pj.pf.' + x); return v === 'pj.pf.' + x ? x : v; };
const STAGE_TONE = { live: 'good', review: 'warn', test: 'warn', dev: 'on', idea: 'plain', paused: 'plain' };
const KIND_COLOR = { app: 'var(--s1)', game: 'var(--s2)', web: 'var(--s3)', api: 'var(--s7)', tool: 'var(--s4)', library: 'var(--s5)', other: 'var(--sx)' };
let pfState = { stage: 'all', q: '', data: null };
// #/projects                         every project (parts folded into the project they belong to)
// #/projects/<key>                   one project: what is going on, numbers, connections, parts, where, details
// #/projects/<key>/connect           every service it can be connected to, as tiles
// #/projects/<key>/connect/<type>[/<id>]   connecting one (or changing a connection)
const pjHref = (key, ...rest) => `#/projects/${encodeURIComponent(key)}${rest.length ? '/' + rest.map(encodeURIComponent).join('/') : ''}`;
const pjPath = () => {
  const m = location.hash.match(/^#\/projects\/([^/?]+)(?:\/(connect)(?:\/([^/?]+)(?:\/([^/?]+))?)?)?/);
  return m ? { key: decodeURIComponent(m[1]), connect: !!m[2], type: m[3] && decodeURIComponent(m[3]), id: m[4] && decodeURIComponent(m[4]) } : null;
};
// A project with its parts: one product whose backend, website… live in their own folders.
function pjGroup(all) {
  const by = new Map(all.map(p => [p.key, p]));
  const tops = all.filter(p => !p.partOf || !by.has(p.partOf));
  for (const t of tops) t.parts = all.filter(p => p.partOf === t.key);
  return tops;
}
const pjMembers = p => [p, ...(p.parts || [])];
const pjLast = p => Math.max(...pjMembers(p).map(x => x.last || 0));
const pjSummary = p => pjMembers(p).map(x => x.summary).filter(Boolean).sort((a, b) => b.at - a.at)[0] || null;
// The devices a project (and its parts) is on, one chip per device.
const pjWhere = p => { const m = new Map(); for (const x of pjMembers(p)) for (const w of x.where) if (!m.has(w.device)) m.set(w.device, w); return [...m.values()]; };
// What its connections returned, with the part they belong to.
function pjResults(p) {
  const out = [];
  for (const x of pjMembers(p)) for (const [id, r] of Object.entries(x.results || {})) {
    const conn = x.connections.find(c => c.id === id);
    out.push({ id, r, conn, owner: x, type: conn ? conn.type : r.type, name: conn ? conn.label : r.type === 'github' ? 'GitHub' : r.type });
  }
  return out;
}
const pjAv = (p, size) => h('span', { class: 'av', style: `background:${KIND_COLOR[p.kind] || 'var(--sx)'};--av:${size || 40}px`, 'aria-hidden': 'true' }, (p.name || '?')[0].toUpperCase());
const pjKindLine = p => [p.kind ? t('pj.kind.' + p.kind) : t('pj.kindUnknown'), p.platforms.length ? p.platforms.map(pfName).join(', ') : ''].filter(Boolean).join(' · ');
const pjStage = p => p.stage ? h('span', { class: 'badge ' + (STAGE_TONE[p.stage] || 'plain') }, t('pj.stage.' + p.stage)) : null;
const pjCrumbs = (...items) => h('nav', { class: 'crumbs', 'aria-label': t('pj.title') }, h('a', { href: '#/projects' }, t('pj.title')), items.map(([label, href]) => [h('span', { 'aria-hidden': 'true' }, '/'), href ? h('a', { href }, label) : h('span', {}, label)]));
const pjMetrics = (ms, n) => ms.length ? h('div', { class: 'pj-metrics' }, ms.slice(0, n).map(m => h('div', { class: 'pj-m' + (m.tone ? ' ' + m.tone : ''), title: m.from || '' }, h('span', { class: 'l' }, m.label), h('b', {}, m.value), m.sub ? h('span', { class: 'note' }, m.sub) : null))) : null;
const pjLines = (ls, n) => ls.length ? h('ul', { class: 'pj-lines' }, ls.slice(0, n).map(l => h('li', {}, h('i', { class: 'dot ' + (l.tone === 'good' ? 'on' : l.tone === 'bad' ? 'off' : l.tone === 'warn' ? 'warn' : '') }), h('b', {}, l.label), ' ', l.text))) : null;

async function pageProjects() {
  const seq = routeSeq;
  const d = await api('/api/projects');
  if (seq !== routeSeq) return;
  pfState.data = d;
  const at = pjPath();
  if (at) return at.connect ? (at.type ? pageConnectForm(d, at) : pageConnectPick(d, at)) : pageProject(d, at);
  const all = pjGroup(d.projects.map(p => ({ ...p })));
  const text = p => pjMembers(p).map(x => `${x.name} ${x.key} ${x.kind} ${x.platforms.join(' ')}`).join(' ').toLowerCase();
  const shown = () => all.filter(p => (pfState.stage === 'hidden' ? p.hidden : !p.hidden) && (pfState.stage === 'all' || pfState.stage === 'hidden' || p.stage === pfState.stage)
    && (!pfState.q || text(p).includes(pfState.q.toLowerCase()))).sort((a, b) => pjLast(b) - pjLast(a));
  const count = st => all.filter(p => !p.hidden && (st === 'all' || p.stage === st)).length;
  const stages = [['all', t('pj.all')], ...d.stages.map(s => [s, t('pj.stage.' + s)]), ['hidden', t('pj.hiddenTab')]].filter(([s]) => s === 'all' || (s === 'hidden' ? all.some(p => p.hidden) : count(s) > 0));
  const grid = h('div', { class: 'pgrid' });
  const draw = () => {
    const list = shown();
    grid.replaceChildren(...(list.length ? list.map(projectCard) : [h('div', { class: 'empty' }, all.length ? t('pj.noMatch') : t('pj.none'))]));
  };
  const search = h('input', { type: 'search', placeholder: t('pj.search'), value: pfState.q, 'aria-label': t('pj.search'), oninput: e => { pfState.q = e.target.value; draw(); } });
  main.replaceChildren(h('div', {},
    pageHead(t('pj.title'), t('pj.sub'), search,
      d.sync ? h('button', { class: 'btn', title: t('pj.fromPeersTip'), onclick: async e => { e.target.disabled = true; await post('/api/projects/sync'); route(); } }, t('pj.fromPeers')) : null),
    h('div', { class: 'pj-tabs' }, seg(stages.map(([s, l]) => [s, s === 'hidden' ? l : `${l} ${count(s)}`]), pfState.stage, v => { pfState.stage = v; route(); })),
    grid,
    h('p', { class: 'note mt' }, t('pj.cli'), ' ', h('code', { class: 'mono' }, 'conductor-project set stage=test part-of=<project>'), ' · ', d.summaryMode === 'auto' ? t('pj.autoSummary') : t('pj.manualSummary'))));
  draw();
  // the numbers and summaries fill in as they arrive
  if (d.projects.some(p => p.busy.summary || p.busy.refresh)) setTimeout(() => { if (main.dataset.view === location.hash && seq === routeSeq) route(); }, 5000);
}

// A card is a link to the project's page: what it is, where, what is going on, its main numbers.
function projectCard(p) {
  const res = pjResults(p), sum = pjSummary(p), last = pjLast(p);
  const metrics = res.filter(x => x.r.ok).flatMap(x => (x.r.metrics || []).map(m => ({ ...m, from: x.name })));
  const lines = res.filter(x => x.r.ok).flatMap(x => (x.r.lines || []).map(l => ({ ...l, from: x.name })));
  const errs = res.filter(x => !x.r.ok).length;
  // GitHub repositories are connected by themselves (gh)
  const conns = pjMembers(p).flatMap(x => [...x.connections, ...(/^git:github\.com\//.test(x.key) && !x.connections.some(c => c.type === 'github') ? [{ type: 'github', auto: true }] : [])]);
  return h('a', { class: 'card pcard' + (p.hidden ? ' dim' : ''), href: pjHref(p.key) },
    h('div', { class: 'pj-top' }, pjAv(p),
      h('div', { class: 'grow' }, h('h3', {}, p.name), h('span', { class: 'note' }, pjKindLine(p))),
      pjStage(p)),
    p.parts.length ? h('div', { class: 'pj-parts' }, p.parts.map(x => h('span', { class: 'chipx' }, h('i', { class: 'sw', style: `background:${KIND_COLOR[x.kind] || 'var(--sx)'}` }), x.name))) : null,
    h('div', { class: 'pj-where' }, pjWhere(p).map(w => h('span', { class: 'chipx', title: w.root }, h('i', { class: 'dot ' + (w.here || w.online ? 'on' : '') }), w.device)),
      last ? h('span', { class: 'note grow-r' }, t('pj.active', { ago: rel(last / 1000) })) : null),
    sum ? h('p', { class: 'pj-sum clamp3' }, sum.text) : p.busy.summary ? h('p', { class: 'pj-sum note' }, t('pj.summarizing')) : null,
    pjMetrics(metrics, 4),
    pjLines(lines, 3),
    h('div', { class: 'pj-foot' },
      conns.length ? h('span', { class: 'logos' }, [...new Map(conns.map(c => [c.type, c])).values()].slice(0, 6).map(c => logo(c.type, 22))) : null,
      h('span', { class: 'note' }, conns.length === 1 ? t('pj.connsOne') : conns.length ? t('pj.connsN', { n: conns.length }) : t('pj.noConns')),
      errs ? h('span', { class: 'msg-err small' }, t('pj.errsN', { n: errs })) : null,
      h('span', { class: 'go grow-r', 'aria-hidden': 'true' }, '→')));
}

async function summarize(p, btn) {
  btn.disabled = true; btn.textContent = t('pj.summarizing');
  const r = await post('/api/projects/summary', { key: p.key });
  if (!r.ok) { btn.textContent = r.error; return; }
  route();
}

// ── one project ──
function pageProject(d, at) {
  const flat = d.projects.map(x => ({ ...x }));
  const tops = pjGroup(flat);
  const p = flat.find(x => x.key === at.key);
  if (!p) { main.replaceChildren(h('div', {}, pjCrumbs(), h('div', { class: 'empty' }, t('pj.gone')))); return; }
  p.parts = p.parts || [];
  const parent = p.partOf ? flat.find(x => x.key === p.partOf) : null;
  document.title = `${p.name} · Conductor`;
  const members = pjMembers(p), sum = pjSummary(p), res = pjResults(p);
  const canRefresh = members.some(x => x.connections.length || /^git:github\.com\//.test(x.key));
  const save = (key, patch) => post('/api/projects/save', { key, ...patch });

  // head
  const head = h('div', { class: 'pd-head' }, pjAv(p, 56),
    h('div', { class: 'grow' }, h('h1', {}, p.name),
      h('p', {}, pjKindLine(p), p.parts.length ? ` · ${t('pj.nParts', { n: p.parts.length })}` : '', ' ', pjStage(p)),
      p.description ? h('p', { class: 'pd-desc' }, p.description) : null,
      p.links.length ? h('div', { class: 'pd-links' }, p.links.map(l => h('a', { class: 'chipx', href: l.url, target: '_blank', rel: 'noopener' }, l.label, ' ↗'))) : null),
    h('div', { class: 'filters' },
      canRefresh ? h('button', { class: 'btn', disabled: p.busy.refresh, onclick: async e => { e.target.disabled = true; e.target.textContent = t('pj.refreshing'); await Promise.all(members.map(x => post('/api/projects/refresh', { key: x.key }))); route(); } }, p.busy.refresh ? t('pj.refreshing') : t('pj.refresh')) : null,
      h('a', { class: 'btn primary', href: pjHref(p.key, 'connect') }, t('pj.addConn'))));

  // what is going on now
  const sessions = members.flatMap(x => x.sessions.map(s => ({ ...s, part: x === p ? '' : x.name }))).sort((a, b) => b.at - a.at).slice(0, 5);
  const now = h('section', { class: 'card' }, h('h2', {}, t('pj.now'), members.some(x => x.dirs.length) ? h('button', { class: 'linkbtn small', onclick: e => summarize(members.filter(x => x.dirs.length).sort((a, b) => b.last - a.last)[0], e.target) }, p.busy.summary ? t('pj.summarizing') : sum ? t('pj.resummarize') : t('pj.summarize')) : null),
    sum ? [h('p', { class: 'pd-sum' }, sum.text), h('p', { class: 'note' }, sum.written ? t('pj.noteBy', { by: sum.by, ago: rel(sum.at / 1000) }) : t('pj.summaryAgo', { ago: rel(sum.at / 1000) }))]
      : h('p', { class: 'note' }, p.busy.summary ? t('pj.summarizing') : t('pj.noSummary')),
    sessions.length ? h('ul', { class: 'pd-sess' }, sessions.map(s => h('li', {}, h('span', {}, s.title || '–'), h('span', { class: 'note' }, [s.part, s.device, rel(s.at / 1000)].filter(Boolean).join(' · '))))) : null);

  const asoSection = p.aso ? asoProjectSection(p.aso) : null;

  // numbers, one block per connection
  const numbers = h('section', { class: 'card' }, h('h2', {}, t('pj.numbers')),
    res.length ? h('div', { class: 'pd-blocks' }, res.map(x => h('div', { class: 'pd-block' },
      h('div', { class: 'pd-bh' }, logo(x.type, 24), h('b', {}, x.name), x.owner !== p ? h('span', { class: 'chipx' }, x.owner.name) : null,
        h('span', { class: 'note grow-r' }, x.r.ok ? t('pj.c.okAgo', { ago: rel(x.r.at / 1000) }) : '')),
      x.r.ok ? [pjMetrics((x.r.metrics || []), 12), pjLines(x.r.lines || [], 12)]
        : h('p', { class: 'msg-err small' }, x.r.error, ' ', x.conn ? h('a', { class: 'linkbtn', href: pjHref(x.owner.key, 'connect', x.conn.type, x.conn.id) }, t('pj.fix')) : null))))
      : h('div', { class: 'pd-empty' }, h('p', {}, t('pj.noNumbers')), h('a', { class: 'btn', href: pjHref(p.key, 'connect') }, t('pj.addConn'))));

  // connections as tiles; a part's under its name
  const connTiles = x => h('div', { class: 'cx-row' },
    x.connections.map(c => { const r = x.results[c.id]; return h('a', { class: 'cx-mini', href: pjHref(x.key, 'connect', c.type, c.id) }, logo(c.type, 32), h('span', { class: 'grow' }, h('b', {}, c.label), h('span', { class: 'note' }, h('i', { class: 'dot ' + (r ? (r.ok ? 'on' : 'off') : '') }), r ? (r.ok ? t('pj.c.okAgo', { ago: rel(r.at / 1000) }) : t('pj.c.failing')) : t('pj.c.notRun')))); }),
    /^git:github\.com\//.test(x.key) && !x.connections.some(c => c.type === 'github') ? h('span', { class: 'cx-mini auto' }, logo('github', 32), h('span', { class: 'grow' }, h('b', {}, 'GitHub'), h('span', { class: 'note' }, t('pj.cx.auto')))) : null,
    h('a', { class: 'cx-mini add', href: pjHref(x.key, 'connect') }, h('span', { class: 'plus', 'aria-hidden': 'true' }, '+'), h('b', {}, t('pj.addConn'))));
  const connections = h('section', { class: 'card' }, h('h2', {}, t('pj.conns'), h('small', {}, t('pj.cx.keysShort'))),
    connTiles(p), p.parts.map(x => [h('h3', { class: 'pd-sub' }, x.name), connTiles(x)]));

  // parts: one product in several folders or repositories
  const others = tops.filter(x => x.key !== p.key && !(x.parts || []).length).sort((a, b) => a.name.localeCompare(b.name));
  const pick = h('select', { 'aria-label': t('pj.addPart') }, h('option', { value: '' }, t('pj.pickProject')), others.map(x => h('option', { value: x.key }, `${x.name} · ${pjKindLine(x)}`)));
  const parts = parent
    ? h('section', { class: 'card' }, h('h2', {}, t('pj.parts')),
      h('p', {}, t('pj.partOfTxt'), ' ', h('a', { href: pjHref(parent.key) }, parent.name), '.'),
      h('button', { class: 'btn', onclick: async () => { await save(p.key, { partOf: '' }); route(); } }, t('pj.makeOwn')))
    : h('section', { class: 'card' }, h('h2', {}, t('pj.parts')),
      h('p', { class: 'note' }, t('pj.partsHint')),
      p.parts.length ? h('ul', { class: 'pd-parts' }, p.parts.map(x => h('li', {}, pjAv(x, 30),
        h('a', { class: 'grow', href: pjHref(x.key) }, h('b', {}, x.name), h('span', { class: 'note' }, [pjKindLine(x), x.where.map(w => w.device).join(', ')].filter(Boolean).join(' · '))),
        h('button', { class: 'btn tiny', onclick: async () => { await save(x.key, { partOf: '' }); route(); } }, t('pj.removePart'))))) : null,
      others.length ? h('div', { class: 'line mt' }, pick, h('button', { class: 'btn', onclick: async () => { if (!pick.value) return pick.focus(); await save(pick.value, { partOf: p.key }); route(); } }, t('pj.addPart'))) : null,
      !p.parts.length && others.length ? h('details', { class: 'mt' }, h('summary', { class: 'note' }, t('pj.makePartOf')),
        h('div', { class: 'line mt' }, (() => {
          const sel = h('select', { 'aria-label': t('pj.makePartOf') }, h('option', { value: '' }, t('pj.pickProject')), others.map(x => h('option', { value: x.key }, x.name)));
          return [sel, h('button', { class: 'btn', onclick: async () => { if (!sel.value) return sel.focus(); await save(p.key, { partOf: sel.value }); location.hash = pjHref(sel.value); } }, t('common.save'))];
        })())) : null);

  // where it is, on which computer
  const where = h('section', { class: 'card' }, h('h2', {}, t('pj.where')),
    h('ul', { class: 'pd-where' }, members.flatMap(x => x.where.map(w => {
      const g = w.git;
      return h('li', {}, h('div', { class: 'line' }, h('i', { class: 'dot ' + (w.here || w.online ? 'on' : '') }), h('b', {}, w.device), x !== p ? h('span', { class: 'chipx' }, x.name) : null),
        h('code', { class: 'mono small' }, w.root || '–'),
        g && g.branch ? h('span', { class: 'note' }, [g.branch, g.dirty ? t('pj.dirty', { n: g.dirty }) : '', g.ahead ? t('pj.ahead', { n: g.ahead }) : '', g.behind ? t('pj.behind', { n: g.behind }) : ''].filter(Boolean).join(' · ')) : null);
    }))),
    p.resultsFrom ? h('p', { class: 'note' }, t('pj.fromDevice', { d: p.resultsFrom })) : null);

  // details anyone can change: here, with conductor-project, or on a paired computer
  const msg = h('span', { role: 'status' });
  const f = {
    name: h('input', { type: 'text', value: p.name, id: 'pf-name' }),
    kind: h('select', { id: 'pf-kind' }, h('option', { value: '' }, '–'), d.kinds.map(k => h('option', { value: k, selected: k === p.kind }, t('pj.kind.' + k)))),
    stage: h('select', { id: 'pf-stage' }, h('option', { value: '' }, '–'), d.stages.map(k => h('option', { value: k, selected: k === p.stage }, t('pj.stage.' + k)))),
    platforms: h('input', { type: 'text', value: p.platforms.join(', '), placeholder: 'ios, android, web, steam', id: 'pf-platforms' }),
    description: h('textarea', { rows: 2, id: 'pf-desc' }, p.description),
    note: h('textarea', { rows: 3, placeholder: t('pj.f.notePh'), id: 'pf-note' }, p.summary && p.summary.written ? p.summary.text : ''),
    links: h('textarea', { rows: 2, placeholder: 'App Store | https://apps.apple.com/…', id: 'pf-links' }, p.links.map(l => `${l.label} | ${l.url}`).join('\n')),
    hidden: h('input', { type: 'checkbox', checked: p.hidden, id: 'pf-hidden' }),
  };
  const row = (id, label, el) => [h('label', { for: id }, label), el];
  const details = h('section', { class: 'card' }, h('h2', {}, t('pj.details')),
    h('div', { class: 'form vert' }, row('pf-name', t('pj.f.name'), f.name), row('pf-kind', t('pj.f.kind'), f.kind), row('pf-stage', t('pj.f.stage'), f.stage),
      row('pf-platforms', t('pj.f.platforms'), f.platforms), row('pf-desc', t('pj.f.desc'), f.description), row('pf-note', t('pj.f.note'), f.note), row('pf-links', t('pj.f.links'), f.links),
      h('label', { class: 'check' }, f.hidden, ' ', t('pj.f.hidden'))),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: async () => {
      const body = { name: f.name.value, kind: f.kind.value, stage: f.stage.value, platforms: f.platforms.value, description: f.description.value, hidden: f.hidden.checked,
        links: f.links.value.split('\n').map(l => l.split('|')).filter(x => x.length >= 2).map(([a, ...b]) => ({ label: a.trim(), url: b.join('|').trim() })) };
      if (f.note.value.trim() !== (p.summary && p.summary.written ? p.summary.text : '')) body.summary = f.note.value.trim();
      const r = await save(p.key, body);
      msg.className = r.ok ? 'msg-ok' : 'msg-err'; msg.textContent = r.ok ? t('common.saved') : r.error;
      if (r.ok) setTimeout(route, 500);
    } }, t('common.save')), msg),
    h('p', { class: 'note mono small' }, p.key));

  main.replaceChildren(h('div', { class: 'pd' },
    pjCrumbs(...(parent ? [[parent.name, pjHref(parent.key)]] : []), [p.name]),
    head,
    h('div', { class: 'pd-grid' }, h('div', { class: 'pd-main' }, now, asoSection, numbers, connections, parts), h('aside', { class: 'pd-side' }, where, details))));
  if (members.some(x => x.busy.summary || x.busy.refresh)) { const seq = routeSeq; setTimeout(() => { if (seq === routeSeq && main.dataset.view === location.hash && !main.contains(document.activeElement)) route(); }, 5000); }
}

// ── ASO status and metrics ──
const asoNumber = v => v == null || !Number.isFinite(Number(v)) ? '–' : NF.format(Number(v));
const asoRank = v => v == null ? '—' : NF.format(v);
function asoBadges(app) {
  const ios = app.ios || {}, play = app.play || {};
  const state = ios.version_state ? (t('aso.state.' + ios.version_state) === 'aso.state.' + ios.version_state ? ios.version_state : t('aso.state.' + ios.version_state)) : '';
  const tracks = play.tracks && typeof play.tracks === 'object' ? Object.keys(play.tracks).join(', ') : '';
  return h('div', { class: 'aso-badges' },
    ios.app_id ? h('span', { class: 'badge good' }, t('aso.ios'), ios.version ? ` ${ios.version}` : '', state ? ` · ${state}` : '') : null,
    play.package ? h('span', { class: 'badge ' + (play.live_in_production ? 'good' : 'plain') }, t('aso.play'), ` · ${play.live_in_production ? t('aso.live') : t('aso.notLive')}`, tracks ? ` · ${tracks}` : '') : null);
}
function asoStoreLinks(app) {
  return h('span', { class: 'aso-links' }, ['ios', 'play'].map(k => app[k] && app[k].store_url ? h('a', { href: app[k].store_url, target: '_blank', rel: 'noopener' }, t(k === 'ios' ? 'aso.appStore' : 'aso.googlePlay')) : null));
}
function asoWeekly(weekly) {
  const rows = Array.isArray(weekly) ? weekly : [];
  if (!rows.length) return h('p', { class: 'note' }, t('aso.noData'));
  const W = 440, H = 120, pad = 12;
  const series = [['impressions', 'var(--accent)'], ['first_downloads', 'var(--s2)']];
  const vals = series.map(([key]) => rows.map(x => Number(x && x[key]) || 0));
  const max = Math.max(1, ...vals.flat());
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': t('aso.weekly') });
  [0, .5, 1].forEach(f => svg.append(s('line', { x1: pad, x2: W - pad, y1: pad + (H - pad * 2) * f, y2: pad + (H - pad * 2) * f, class: 'gl' })));
  series.forEach(([key, color], si) => {
    const points = vals[si].map((v, i) => `${pad + i * (W - pad * 2) / Math.max(1, rows.length - 1)},${H - pad - v / max * (H - pad * 2)}`).join(' ');
    svg.append(s('polyline', { points, fill: 'none', stroke: color, 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  });
  return h('div', { class: 'aso-chart' }, svg, h('div', { class: 'aso-legend' }, h('span', {}, h('i', { style: 'background:var(--accent)' }), t('aso.impressions')), h('span', {}, h('i', { style: 'background:var(--s2)' }), t('aso.downloads'))));
}
function asoAnalytics(app, compact = false) {
  const a = app.analytics || {};
  if (a.available === false) return h('p', { class: 'note' }, t('aso.noAnalytics', { reason: a.reason || t('aso.noData') }));
  const last = a.last_28d || {}, prev = a.prev_28d || {};
  const metrics = [['impressions', 'aso.impressions'], ['page_views', 'aso.pageViews'], ['first_downloads', 'aso.downloads'], ['installs', 'aso.installs'], ['conversion_from_impression', 'aso.conversion']];
  return h('div', {}, h('div', { class: 'aso-metrics' }, metrics.map(([key, label]) => {
    const current = last[key], before = prev[key];
    const isRate = key.includes('conversion') || key.includes('rate');
    const fmt = v => v == null ? '–' : isRate ? pct(Number(v) > 1 ? Number(v) / 100 : Number(v)) : asoNumber(v);
    const delta = current != null && before != null ? Number(current) - Number(before) : null;
    return h('div', { class: 'aso-metric' }, h('span', { class: 'note' }, t(label)), h('b', {}, fmt(current)), h('small', { class: delta == null ? 'note' : delta > 0 ? 'good' : delta < 0 ? 'bad' : 'note' }, delta == null ? '–' : `${delta > 0 ? '+' : ''}${fmt(delta)}`));
  })), compact ? null : asoWeekly(a.weekly));
}
let asoSort = 'rank'; // rank (ranked terms first, best on top) → country ↑ → country ↓
function asoRankTable(ranks, compact = false, from = 0, to = Infinity) {
  let rows = (Array.isArray(ranks) ? ranks : []).slice();
  const byCountry = (a, b) => (String(a.country || '').localeCompare(String(b.country || '')) * (asoSort === 'desc' ? -1 : 1)) || String(a.term || '').localeCompare(String(b.term || ''));
  rows.sort(asoSort === 'rank' ? (a, b) => ((a.latest == null) - (b.latest == null)) || ((a.latest ?? 0) - (b.latest ?? 0)) || byCountry(a, b) : byCountry);
  rows = rows.slice(from, compact ? Math.min(to, 5) : to); // sort the whole list first, then cut
  const body = rows.map(r => {
    const change = r.latest == null || r.previous == null ? null : Number(r.previous) - Number(r.latest);
    const pts = Array.isArray(r.points) ? r.points : [];
    const spark = pts.length > 1 ? (() => {
      const ns = pts.map(x => x && x.rank == null ? 201 : Number(x && x.rank) || 201), max = Math.max(...ns), min = Math.min(...ns);
      const svg = s('svg', { class: 'aso-spark', viewBox: `0 0 ${Math.max(20, ns.length * 5)} 20`, 'aria-hidden': 'true' });
      svg.append(s('polyline', { points: ns.map((v, i) => `${i * 5},${18 - (v - min) / Math.max(1, max - min) * 16}`).join(' '), fill: 'none', stroke: 'var(--accent)', 'stroke-width': 1.5 }));
      return svg;
    })() : '–';
    return h('tr', {}, h('td', {}, (r.country || '–').toUpperCase()), h('td', {}, r.term || '–'), h('td', { class: 'n' }, asoRank(r.latest)), h('td', { class: 'n ' + (change > 0 ? 'good' : change < 0 ? 'bad' : '') }, change == null ? '–' : `${change > 0 ? '▲' : change < 0 ? '▼' : '·'} ${Math.abs(change)}`), h('td', {}, spark));
  });
  return rows.length ? h('div', { class: 'tw' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, h('button', { class: 'aso-sort', onclick: () => { asoSort = asoSort === 'rank' ? 'asc' : asoSort === 'asc' ? 'desc' : 'rank'; route(); } }, t('aso.country'), asoSort === 'asc' ? ' ↑' : asoSort === 'desc' ? ' ↓' : '')), h('th', {}, t('aso.term')), h('th', { class: 'n' }, t('aso.rank')), h('th', { class: 'n' }, t('aso.change')), h('th', {}))), h('tbody', {}, body))) : h('p', { class: 'note' }, t('aso.noData'));
}
function asoTimeline(app, limit = 30) {
  const items = [ ...(Array.isArray(app.markers) ? app.markers.filter(Boolean).map(x => ({ ...x, type: 'marker', at: x.date })) : []), ...(Array.isArray(app.changes) ? app.changes.filter(Boolean).map(x => ({ ...x, type: 'change' })) : []) ]
    .sort((a, b) => new Date(b.at || b.date || 0) - new Date(a.at || a.date || 0)).slice(0, limit);
  return items.length ? h('ul', { class: 'aso-timeline' }, items.map(x => h('li', {}, h('time', {}, x.at || x.date ? dt(x.at || x.date) : '–'), h('span', { class: 'badge plain' }, x.type === 'change' ? (x.stores || []).join(', ') || t('aso.timeline') : x.kind || t('aso.timeline')), h('span', {}, x.type === 'change' ? [x.proposal, (x.locales || []).join(', '), t('aso.fields', { n: x.count ?? (x.fields || []).length })].filter(Boolean).join(' · ') : x.text || '–')))) : h('p', { class: 'note' }, t('aso.noData'));
}
function asoAppCard(app, compact = false) {
  app = app || {};
  const hours = app.snapshot_at ? Math.max(0, Math.floor((Date.now() - new Date(app.snapshot_at).getTime()) / 3600000)) : null;
  const snap = app.snapshot_at ? h('span', { class: 'note' }, t('aso.snapshot', { ago: t('aso.hours', { n: asoNumber(hours) }) }), app.stale ? h('span', { class: 'badge warn' }, t('aso.stale')) : null) : null;
  const findings = app.findings || {}, top = Array.isArray(findings.top) ? findings.top : [];
  return h('article', { class: 'card aso-card' },
    h('header', { class: 'aso-head' }, h('div', { class: 'grow' }, h('h2', {}, app.name || app.key || '–'), asoBadges(app)), h('div', { class: 'aso-head-meta' }, snap, asoStoreLinks(app))),
    h('section', { class: 'aso-block' }, h('h3', {}, t('aso.analytics')), asoAnalytics(app, compact)),
    h('section', { class: 'aso-block' }, h('h3', {}, t('aso.ranks')), asoRankTable(app.ranks, compact, 0, 15), !compact && (app.ranks || []).length > 15 ? h('details', {}, h('summary', {}, t('aso.showAll', { n: app.ranks.length })), asoRankTable(app.ranks, false, 15)) : null),
    compact ? h('section', { class: 'aso-block' }, h('h3', {}, t('aso.timeline')), asoTimeline(app, 3)) : h('div', { class: 'grid g2 aso-lower' },
      h('section', { class: 'aso-block' }, h('h3', {}, t('aso.timeline')), asoTimeline(app)),
      h('section', { class: 'aso-block' }, h('h3', {}, t('aso.findings'), h('small', {}, ['high', 'medium', 'low'].map(k => `${t('aso.' + k)}: ${asoNumber(findings.counts && findings.counts[k] || 0)}`).join(' · '))),
        top.length ? top.map(f => h('details', { class: 'aso-finding' }, h('summary', {}, h('span', { class: 'badge ' + (f.severity === 'high' ? 'bad' : f.severity === 'medium' ? 'warn' : 'plain') }, f.severity || '–'), ' ', f.message || f.id || '–'), f.fix ? h('p', {}, h('b', {}, t('aso.fix')), ': ', f.fix) : null)) : h('p', { class: 'note' }, t('aso.noData')))),
    compact ? h('a', { class: 'linkbtn', href: '#/aso' }, t('aso.open')) : null);
}
function asoProjectSection(app) { return h('section', {}, h('h2', { class: 'aso-section-title' }, t('aso.project')), asoAppCard(app, true)); }
async function pageAso() {
  const seq = routeSeq, data = await api('/api/aso');
  if (seq !== routeSeq) return;
  const daily = data.daily || {}, apps = Array.isArray(data.apps) ? data.apps : [];
  const warnings = apps.flatMap(app => (Array.isArray(app && app.warnings) ? app.warnings : []).map(w => ({ app: app && (app.name || app.key) || '', text: String(w) })));
  const runCard = h('section', { class: 'card aso-daily' });
  const paintRun = current => {
    const run = current.run || { running: false, log_tail: [] }, state = current.daily || {};
    const log = Array.isArray(run.log_tail) ? run.log_tail : [];
    runCard.replaceChildren(...[h('h2', {}, t('aso.daily')), h('span', { class: 'note' }, run.running ? t('aso.running') : (state.last_run_at ? dt(state.last_run_at) : (daily.last_run_at ? dt(daily.last_run_at) : '–'))),
      state.ok === false || daily.ok === false ? h('span', { class: 'badge bad' }, t('aso.errors', { n: ((state.errors || daily.errors) || []).length })) : null,
      h('button', { class: 'btn', disabled: run.running ? true : null, onclick: async e => {
        e.currentTarget.disabled = true;
        const result = await post('/api/aso/run');
        const fresh = await api('/api/aso'); paintRun(fresh);
        if (!result.ok) runCard.append(h('p', { class: 'msg-err' }, result.reason || result.error));
        if (fresh.run && fresh.run.running && !window.asoPollTimer) window.asoPollTimer = setInterval(async () => {
          if (location.hash !== '#/aso') { clearInterval(window.asoPollTimer); window.asoPollTimer = null; return; }
          try { const next = await api('/api/aso'); paintRun(next); if (!next.run.running) { clearInterval(window.asoPollTimer); window.asoPollTimer = null; } } catch {}
        }, 15000);
      } }, run.running ? t('aso.running') : t('aso.runNow')),
      Array.isArray(state.errors || daily.errors) && (state.errors || daily.errors || []).length ? h('ul', { class: 'aso-warnings' }, (state.errors || daily.errors).map(e => h('li', {}, String(e)))) : null,
      h('details', {}, h('summary', {}, t('aso.log')), h('pre', { class: 'mono out' }, log.join('\n') || t('aso.noLog')))].filter(x => x != null)); // null would be shown as the text "null"
  };
  paintRun(data);
  main.replaceChildren(h('div', {}, pageHead(t('aso.title'), t('aso.sub')),
    runCard,
    !data.available ? h('section', { class: 'card' }, h('h2', {}, t('aso.unavailable')), h('p', { class: 'note' }, data.reason || t('aso.noData'))) : null,
    warnings.length ? h('section', { class: 'card aso-daily' }, h('h2', {}, t('aso.warnings')), h('ul', { class: 'aso-warnings' }, warnings.map(w => h('li', {}, w.app ? `${w.app}: ${w.text}` : w.text)))) : null,
    data.available ? (apps.length ? h('div', { class: 'grid aso-apps' }, apps.map(app => asoAppCard(app))) : h('section', { class: 'card empty' }, t('aso.noData'))) : null));
  if (window.asoPollTimer) clearInterval(window.asoPollTimer);
  if (data.run && data.run.running) window.asoPollTimer = setInterval(async () => {
    if (location.hash !== '#/aso') { clearInterval(window.asoPollTimer); window.asoPollTimer = null; return; }
    try { const fresh = await api('/api/aso'); paintRun(fresh); if (!fresh.run.running) { clearInterval(window.asoPollTimer); window.asoPollTimer = null; } } catch {}
  }, 15000);
}

// ── connect a service: every one as a tile ──
function pageConnectPick(d, at) {
  const p = d.projects.find(x => x.key === at.key);
  if (!p) { main.replaceChildren(h('div', {}, pjCrumbs(), h('div', { class: 'empty' }, t('pj.gone')))); return; }
  document.title = `${t('pj.cx.title')} · ${p.name} · Conductor`;
  const has = new Set(p.connections.map(c => c.type));
  if (/^git:github\.com\//.test(p.key)) has.add('github');
  const groups = [...new Set(d.connectors.map(c => c.group))];
  const body = h('div', { class: 'cx-groups' });
  let q = '';
  const draw = () => body.replaceChildren(...groups.map(g => {
    const list = d.connectors.filter(c => c.group === g && (!q || `${c.label} ${t('pj.cx.d.' + c.id)}`.toLowerCase().includes(q)));
    return list.length ? h('section', { class: 'cx-group' }, h('h2', {}, t('pj.g.' + g)),
      h('div', { class: 'cx-grid', style: `--n:${list.length}` }, list.map(c => h('a', { class: 'cx-tile' + (has.has(c.id) ? ' on' : ''), href: pjHref(p.key, 'connect', c.id) },
        has.has(c.id) ? h('span', { class: 'cx-on' }, '✓ ', t('pj.cx.connected')) : null,
        logo(c.id, 52), h('b', {}, c.label), h('span', { class: 'note' }, t('pj.cx.d.' + c.id)))))) : null;
  }).filter(Boolean));
  const search = h('input', { type: 'search', placeholder: t('pj.cx.search'), 'aria-label': t('pj.cx.search'), oninput: e => { q = e.target.value.toLowerCase(); draw(); } });
  main.replaceChildren(h('div', {}, pjCrumbs([p.name, pjHref(p.key)], [t('pj.cx.title')]),
    pageHead(t('pj.cx.title'), t('pj.cx.sub', { name: p.name }), search), body));
  draw();
  search.focus();
}

// ── connect one service (or change a connection) ──
function pageConnectForm(d, at) {
  const p = d.projects.find(x => x.key === at.key);
  const def = d.connectors.find(c => c.id === at.type);
  if (!p || !def) { main.replaceChildren(h('div', {}, pjCrumbs(), h('div', { class: 'empty' }, t('pj.gone')))); return; }
  let conn = at.id ? p.connections.find(c => c.id === at.id) : null;
  document.title = `${def.label} · ${p.name} · Conductor`;
  const inputs = {}, msg = h('span', { role: 'status' }), result = h('div', { class: 'cx-result' });
  const label = h('input', { type: 'text', value: conn ? conn.label : def.label, id: 'cx-label' });
  const fields = def.fields.map(fd => {
    const v = conn ? conn.fields[fd.key] || '' : '';
    const id = 'cx-' + fd.key;
    const el = fd.multiline ? h('textarea', { id, rows: fd.secret ? 5 : 3, placeholder: fd.secret && v ? t('pj.c.keep') : fd.placeholder || '', spellcheck: 'false' }, fd.secret ? '' : v)
      : h('input', { id, type: fd.secret ? 'password' : 'text', value: fd.secret ? '' : v, placeholder: fd.secret && v ? t('pj.c.keep') : fd.placeholder || '', autocomplete: 'off', spellcheck: 'false' });
    inputs[fd.key] = { el, fd, had: !!v };
    return [h('label', { for: id }, fd.label, fd.optional ? h('span', { class: 'note' }, ` (${t('pj.c.optional')})`) : null), el];
  });
  const saveBtn = h('button', { class: 'btn primary', onclick: async () => {
    const vals = {};
    for (const [k, { el, fd, had }] of Object.entries(inputs)) vals[k] = fd.secret && had && !el.value ? '••••' : el.value;
    saveBtn.disabled = true; msg.className = 'note'; msg.textContent = t('pj.c.testing'); result.replaceChildren();
    const r = await post('/api/projects/connection', { key: p.key, id: conn && conn.id, type: def.id, label: label.value, fields: vals });
    saveBtn.disabled = false;
    if (!r.ok) { msg.className = 'msg-err'; msg.textContent = r.error; return; }
    const res = r.result;
    if (!conn && r.id) { conn = { id: r.id }; history.replaceState(null, '', pjHref(p.key, 'connect', def.id, r.id)); main.dataset.view = location.hash; msg.after(removeBtn()); }
    msg.className = res && res.ok ? 'msg-ok' : 'msg-err';
    msg.textContent = res && res.ok ? t('pj.c.works', { n: (res.metrics || []).length + (res.lines || []).length }) : t('pj.c.savedButFails', { error: res ? res.error : '' });
    if (res && res.ok) result.replaceChildren(h('h3', {}, t('pj.cx.result')), pjMetrics(res.metrics || [], 12), pjLines(res.lines || [], 12), h('a', { class: 'btn mt', href: pjHref(p.key) }, t('pj.cx.backTo', { name: p.name })));
  } }, t('pj.c.saveTest'));
  const removeBtn = () => h('button', { class: 'btn danger grow-r', onclick: async () => { await post('/api/projects/connection/delete', { key: p.key, id: conn.id }); location.hash = pjHref(p.key); } }, t('pj.c.remove'));
  const remove = conn ? removeBtn() : null;
  main.replaceChildren(h('div', {},
    pjCrumbs([p.name, pjHref(p.key)], [t('pj.cx.title'), pjHref(p.key, 'connect')], [def.label]),
    h('div', { class: 'pd-head' }, logo(def.id, 56), h('div', { class: 'grow' }, h('h1', {}, conn ? conn.label || def.label : def.label), h('p', {}, t('pj.cx.d.' + def.id), ' · ', p.name))),
    h('div', { class: 'pd-grid' },
      h('div', { class: 'pd-main' }, h('section', { class: 'card' },
        h('div', { class: 'form vert' }, h('label', { for: 'cx-label' }, t('pj.c.label')), label, fields),
        h('div', { class: 'actions' }, saveBtn, h('a', { class: 'btn', href: pjHref(p.key) }, t('common.close')), msg, remove), result)),
      h('aside', { class: 'pd-side' }, h('section', { class: 'card' }, h('h2', {}, t('pj.cx.how')), h('p', { class: 'cx-help' }, def.help), h('p', { class: 'note' }, t('pj.cx.keysStay')))))));
  const first = Object.values(inputs)[0];
  if (first && !conn) first.el.focus();
}

const PAGES = { overview: pageOverview, projects: pageProjects, aso: pageAso, usage: pageUsage, accounts: pageAccounts, devices: pageDevices, workers: pageWorkers, tasks: pageTasks, office: pageOffice, settings: pageSettings };
let routeSeq = 0;
async function route() {
  let page = (location.hash.match(/^#\/(\w+)/) || [])[1] || 'overview';
  if (page === 'claude') page = 'usage'; // old links
  const fn = PAGES[page] || pageOverview;
  document.querySelectorAll('.nav a[data-page]').forEach(a => { const on = a.dataset.page === page; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  const seq = ++routeSeq;
  hideTip();
  const same = main.dataset.view === location.hash, y = scrollY;
  if (!same) { main.replaceChildren(h('div', { class: 'empty' }, t('common.loading'))); scrollTo(0, 0); }
  main.dataset.page = page; main.dataset.view = location.hash;
  document.title = `${t('nav.' + page)} · Conductor`;
  try { await fn(); if (same && seq === routeSeq) scrollTo(0, y); } catch (e) { if (seq === routeSeq) main.replaceChildren(h('section', { class: 'card' }, h('h2', {}, t('common.error')), h('pre', { class: 'mono' }, String(e.message || e)))); }
}
function setIdx(ix) {
  if (!ix) return;
  $('#idxStatus').textContent = ix.running ? t('idx.running', ix) : t('idx.done', { total: ix.total, ago: ix.lastScan ? rel(ix.lastScan / 1000) : '' });
  if (ix.running && ['overview', 'usage'].includes(main.dataset.page)) setTimeout(() => { if (['overview', 'usage'].includes(main.dataset.page)) route(); }, 4000);
}

// static chrome text
document.documentElement.lang = LANG;
document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
document.querySelectorAll('[data-i18n-title]').forEach(el => { el.title = t(el.dataset.i18nTitle); el.setAttribute('aria-label', t(el.dataset.i18nTitle)); });
document.querySelectorAll('[data-lang]').forEach(b => { b.classList.toggle('on', b.dataset.lang === LANG); b.addEventListener('click', () => setLang(b.dataset.lang)); });

function applyTheme(th) {
  if (th === 'light' || th === 'dark') document.documentElement.dataset.theme = th; else delete document.documentElement.dataset.theme;
  document.querySelectorAll('[data-theme-set]').forEach(b => b.classList.toggle('on', b.dataset.themeSet === (th || 'auto')));
  try { localStorage.setItem('conductor-theme', th || 'auto'); } catch {}
}
let savedTheme = 'auto';
try { savedTheme = localStorage.getItem('conductor-theme') || 'auto'; } catch {}
applyTheme(savedTheme);
document.querySelectorAll('[data-theme-set]').forEach(b => b.addEventListener('click', () => { applyTheme(b.dataset.themeSet); main.dataset.page = ''; route(); }));

addEventListener('hashchange', route);
const refreshIdx = () => api('/api/usage?days=1').then(u => setIdx(u.indexing)).catch(() => {});
refreshIdx(); setInterval(refreshIdx, 60000);
const editing = () => document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
setInterval(() => { if (main.dataset.page === 'overview' && !dlg.open && !editing() && document.visibilityState === 'visible') route(); }, 60000);
// Live state: the running tasks in the top bar, a refresh of Overview and Tasks when a task starts or ends,
// and a reload when the server was updated underneath this tab. Pages with forms are never re-rendered from here.
let liveSig = null, serverVersion = null;
async function pollLive() {
  if (document.visibilityState !== 'visible') return;
  let l;
  try { l = await api('/api/live'); } catch { return; }
  if (serverVersion && l.version !== serverVersion) return location.reload();
  serverVersion = l.version;
  $('#live').replaceChildren(h('i', { class: 'pulse' + (l.active.length ? '' : ' idle'), 'aria-hidden': 'true' }),
    l.active.length ? t('live.running', { n: NF.format(l.active.length) }) : h('span', { class: 'long' }, l.lastT ? t('live.idle', { ago: rel(l.lastT) }) : t('live.none')));
  const sig = l.active.map(r => r.id).join() + '|' + l.lastId;
  const stale = liveSig !== null && sig !== liveSig && ['overview', 'tasks'].includes(main.dataset.page);
  if (stale && (dlg.open || editing())) return; // try again on the next tick
  liveSig = sig;
  if (stale) route();
}
pollLive(); setInterval(pollLive, 4000);
document.addEventListener('visibilitychange', pollLive);
setInterval(() => document.querySelectorAll('.elapsed').forEach(el => { el.textContent = dur(Date.now() / 1000 - +el.dataset.t); }), 1000);
loadModelOrder().then(route);
