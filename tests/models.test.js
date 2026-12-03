'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ModelUsage, parseCodexSession, codexLogTokens } = require('../dashboard/lib/models');
const { UsageIndex } = require('../dashboard/lib/usage');

const day = '2026-12-01T10:00:00.000Z';
const codexLines = [
  { timestamp: day, type: 'session_meta', payload: { id: 'sess-1', cwd: '/x/projects/game' } },
  { timestamp: day, type: 'turn_context', payload: { model: 'gpt-6-luna', cwd: '/x/projects/game' } },
  { timestamp: day, type: 'event_msg', payload: { type: 'token_count', info: null } },
  { timestamp: day, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 50 } } } },
  { timestamp: day, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 500, cached_input_tokens: 0, output_tokens: 20 } } } },
].map(x => JSON.stringify(x)).join('\n');

test('Codex session files: per-turn usage, cached input apart', () => {
  const s = parseCodexSession(codexLines);
  assert.strictEqual(s.id, 'sess-1');
  assert.strictEqual(s.project, 'game');
  const [k] = Object.keys(s.rows);
  assert.match(k, /\|gpt-6-luna$/);
  assert.deepStrictEqual(s.rows[k], [900, 70, 0, 600, 2]);
});

test('codex exec logs: the "tokens used" total', () => {
  assert.strictEqual(codexLogTokens('...\ntokens used\n65,100\n'), 65100);
  assert.strictEqual(codexLogTokens('tokens used\n1.234\nmore\ntokens used\n2,000'), 2000);
  assert.strictEqual(codexLogTokens('no total here'), null);
});

test('one report over Claude Code, Codex sessions and delegated tasks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-models-'));
  try {
    const codexHome = path.join(dir, 'codex'), logs = path.join(dir, 'logs');
    fs.mkdirSync(path.join(codexHome, 'sessions', '2026', '12', '01'), { recursive: true });
    fs.mkdirSync(logs);
    fs.writeFileSync(path.join(codexHome, 'sessions', '2026', '12', '01', 'rollout-a.jsonl'), codexLines);
    fs.writeFileSync(path.join(logs, 'r1.log'), 'work\ntokens used\n3,000\n');
    const now = new Date(day).getTime();
    const usage = new UsageIndex({ projectsDir: path.join(dir, 'none'), indexFile: null, home: dir, resolveRepos: false });
    const date = require('../dashboard/lib/usage').localDate(now);
    usage.data.daily[`${date}|game|claude-opus-5-5|0|s`] = [1e6, 1e5, 0, 0, 0, 4];
    const runs = [
      { id: 'r1', t: now / 1000, worker: 'codex', model: 'gpt-6-luna', rc: 0, secs: 60, project: 'game', log: '/somewhere/r1.log' },
      { id: 'r2', t: now / 1000, worker: 'gemini', model: 'image', rc: 1, secs: 30, project: 'game', log: '' },
    ];
    const m = new ModelUsage({ usage, readRuns: () => runs, codexHome, logsDir: logs });
    const r = m.report(7, '', { 'claude-opus-5-5': { in: 4, out: 20, cr: 0.2 } }, now);
    const by = Object.fromEntries(r.sources.map(x => [x.key, x]));
    assert.strictEqual(by.claude.cost, 4 + 2); // 1M in × $4 + 100K out × $20
    assert.strictEqual(by.codex.tokens, 900 + 70 + 600 + 3000);
    assert.strictEqual(by.codex.tasks, 1);
    assert.strictEqual(by.codex.priced, false);
    assert.strictEqual(by.gemini.tasks, 1);
    assert.strictEqual(by.gemini.ok, 0);
    assert.deepStrictEqual(r.tokenless, ['gemini']);
    assert.deepStrictEqual(r.unpriced, ['gpt-6-luna']);
    assert.strictEqual(r.sessions.length, 1); // the Codex session (the Claude index here has none)
    assert.strictEqual(r.totals.tasks, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an unreadable transcript is skipped, not the end of the index', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-usage-'));
  try {
    const line = JSON.stringify({ type: 'assistant', timestamp: day, cwd: '/p/app', sessionId: 's', message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 5 } } });
    fs.writeFileSync(path.join(dir, 'a.jsonl'), line + '\n');
    fs.writeFileSync(path.join(dir, 'b.jsonl'), line.replace('m1', 'm2') + '\n');
    const u = new UsageIndex({ projectsDir: dir, indexFile: null, home: '/', resolveRepos: false });
    const orig = u.scanFile.bind(u);
    u.scanFile = f => (f.endsWith('a.jsonl') ? Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' })) : orig(f));
    await u.scan();
    assert.strictEqual(u.progress.error, null);
    assert.strictEqual(u.progress.skipped, 1);
    assert.strictEqual(Object.values(u.data.daily).reduce((a, b) => a + b[1], 0), 5);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- model names ----------
const names = require('../lib/modelnames');
test('models are named the same everywhere, variants merged', () => {
  const c = (m, w) => names.canon(m, w);
  assert.deepStrictEqual(c('claude-sonnet-5-5-medium', 'gemini'), { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' });
  assert.deepStrictEqual(c('sonnet', 'claude'), c('claude-sonnet-5-5'));
  assert.strictEqual(c('claude-haiku-5-5@long').id, 'claude-haiku-5-5');
  assert.strictEqual(c('claude-opus-5-5[1m]').label, 'Opus 5.5');
  assert.strictEqual(c('gpt-6-luna', 'codex').label, 'GPT-6 Luna');
  assert.strictEqual(c('gemini-4-argon-high', 'gemini').label, 'Gemini 4 Argon');
  assert.strictEqual(c('image', 'gemini').label, 'Gemini image');
  assert.strictEqual(c('auto', 'copilot').label, 'Copilot auto');
  assert.strictEqual(c('', 'codex').label, 'Codex default');
});
