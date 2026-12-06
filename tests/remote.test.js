'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createRemoteHost } = require('../lib/remotehost');
const { createSync } = require('../lib/sync');
const { serve, TOOLS } = require('../lib/remote');

const free = () => new Promise(r => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

test('the level set on the computer decides, and credentials are never read', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crem-'));
  let level = 'off';
  const log = path.join(home, 'remote.log');
  const actions = [];
  const h = createRemoteHost({ home, level: () => level, logFile: log, onAction: r => actions.push(r) });
  try {
    fs.mkdirSync(path.join(home, 'proj'));
    fs.writeFileSync(path.join(home, 'proj', 'a.txt'), 'hello');
    fs.writeFileSync(path.join(home, 'proj', '.env'), 'KEY=1');
    fs.mkdirSync(path.join(home, '.ssh'));
    fs.writeFileSync(path.join(home, '.ssh', 'config'), 'x');
    fs.mkdirSync(path.join(home, '.claude', 'conductor', 'sync'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'conductor', 'sync', 'identity.json'), '{}');
    fs.symlinkSync(path.join(home, '.ssh'), path.join(home, 'proj', 'sneaky'));

    await assert.rejects(h.handle('pc', { op: 'r_ls', path: '~' }), /off on that computer/);
    level = 'read';
    const ls = (await h.handle('pc', { op: 'r_ls', path: '~/proj' }))[0];
    assert.deepStrictEqual(ls.entries.map(e => e.name).sort(), ['.env', 'a.txt', 'sneaky']);
    const [head, raw] = await h.handle('pc', { op: 'r_read', path: path.join(home, 'proj', 'a.txt') });
    assert.strictEqual(head.size, 5); assert.strictEqual(raw.toString(), 'hello');
    for (const p of ['~/proj/.env', '~/.ssh/config', '~/.ssh', '~/proj/sneaky/config', '~/.claude/conductor/sync/identity.json']) {
      await assert.rejects(h.handle('pc', { op: 'r_read', path: p }), /never shared/, p);
    }
    await assert.rejects(h.handle('pc', { op: 'r_read', path: 'proj/a.txt' }), /absolute/);
    await assert.rejects(h.handle('pc', { op: 'r_exec', command: 'echo hi' }), /reading only/);

    level = 'full';
    const r = (await h.handle('pc', { op: 'r_exec', command: process.platform === 'win32' ? 'Write-Output hi' : 'echo hi; echo err >&2', cwd: '~/proj', wait: 10 }))[0];
    assert.ok(r.done); assert.strictEqual(r.rc, 0); assert.match(r.output, /hi/);
    const long = (await h.handle('pc', { op: 'r_exec', command: 'sleep 5', wait: 0 }))[0];
    assert.strictEqual(long.done, false);
    await h.handle('pc', { op: 'r_stop', job: long.job });
    const after = (await h.handle('pc', { op: 'r_job', job: long.job, wait: 5 }))[0];
    assert.ok(after.done);
    await h.handle('pc', { op: 'r_write', path: '~/proj/b.txt', content: 'written' });
    assert.strictEqual(fs.readFileSync(path.join(home, 'proj', 'b.txt'), 'utf8'), 'written');
    await assert.rejects(h.handle('pc', { op: 'r_write', path: '~/.ssh/authorized_keys', content: 'x' }), /never shared/);

    const audit = h.recent();
    assert.ok(audit.some(a => a.op === 'r_exec' && a.peer === 'pc'));
    assert.deepStrictEqual(actions.map(a => a.op), ['r_exec', 'r_exec', 'r_write']);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a paired computer reads and runs on the other one through the encrypted channel', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crem-'));
  const mk = n => { const home = path.join(tmp, n); fs.mkdirSync(home, { recursive: true }); return home; };
  const [ha, hb] = [mk('mac'), mk('pc')];
  fs.writeFileSync(path.join(hb, 'notes.txt'), 'on the pc');
  let levelB = 'read';
  const hostB = createRemoteHost({ home: hb, level: () => levelB, logFile: path.join(hb, 'remote.log'), version: '9.9.9' });
  const [pa, pb] = [await free(), await free()];
  const base = (home, port, name) => ({ home, projectsDir: path.join(home, 'projects'), stateDir: path.join(home, 'state'), port, name, discovery: false, git: async () => null, bind: '127.0.0.1', pullMs: 3600e3 });
  const a = createSync(base(ha, pa, 'mac'));
  const b = createSync({ ...base(hb, pb, 'pc'), remote: hostB });
  await a.start(); await b.start();
  try {
    const p = await a.pair('127.0.0.1', pb); a.confirm(p.id); b.accept(a.id);
    const info = (await a.call('PC', { op: 'r_info' })).head.info;
    assert.strictEqual(info.conductor, '9.9.9');
    assert.strictEqual(info.home, hb);
    assert.strictEqual(info.level, 'read');
    const r = await a.call('pc', { op: 'r_read', path: '~/notes.txt' });
    assert.strictEqual(r.raw.toString(), 'on the pc');
    await assert.rejects(a.call('pc', { op: 'r_exec', command: 'echo x' }), /reading only/);
    levelB = 'full';
    const j = (await a.call('pc', { op: 'r_exec', command: 'echo from-the-pc', wait: 10 })).head;
    assert.match(j.output, /from-the-pc/);
    await assert.rejects(a.call('nobody', { op: 'r_info' }), /no paired computer/);
    await a.syncNow();
    assert.strictEqual((await a.status()).peers[0].remote, 'full');
    // the other way round: mac has no remote host, so it allows nothing
    await assert.rejects(b.call('mac', { op: 'r_info' }), /unknown op/);
  } finally { await a.stop(); await b.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('the devices MCP server lists its tools and reports errors as tool errors', async () => {
  const { PassThrough } = require('stream');
  const input = new PassThrough(), output = new PassThrough();
  const lines = [];
  output.on('data', d => lines.push(...String(d).split('\n').filter(Boolean).map(l => JSON.parse(l))));
  serve({ client: { call: async n => { if (n === 'devices') return 'pc — win32'; throw new Error('nope'); } }, tools: TOOLS, input, output });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'devices', arguments: {} } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'device_read', arguments: {} } }) + '\n');
  await new Promise(r => setTimeout(r, 50));
  assert.strictEqual(lines.find(l => l.id === 1).result.tools.length, TOOLS.length);
  assert.strictEqual(lines.find(l => l.id === 2).result.content[0].text, 'pc — win32');
  assert.ok(lines.find(l => l.id === 3).result.isError);
});
