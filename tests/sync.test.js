'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createSync, pathMapper, lineKeyer, normRemote, pairCode, validRel, kindOf, cleanName } = require('../lib/sync');

test('git remotes compare the same over ssh and https', () => {
  const want = 'github.com/furkandvrc/conductor';
  for (const u of ['git@github.com:furkandvrc/conductor.git', 'https://github.com/furkandvrc/conductor', 'ssh://git@github.com/FurkanDvrc/conductor.git', 'https://user@github.com/furkandvrc/conductor.git/']) assert.strictEqual(normRemote(u), want, u);
  assert.strictEqual(normRemote('ssh://git@host:2222/team/app.git'), 'host/team/app');
  assert.strictEqual(normRemote(''), '');
});

test('paths move between a Mac and a Windows folder and back', () => {
  const mac = { root: '/Users/f/Documents/projects/game', home: '/Users/f' };
  const win = { root: 'C:\\Users\\F\\code\\game', home: 'C:\\Users\\F' };
  const toWin = pathMapper([[mac.root, win.root], [mac.home, win.home]]);
  const toMac = pathMapper([[win.root, mac.root], [win.home, mac.home]]);
  const line = { cwd: mac.root, message: { content: [{ type: 'tool_use', input: { file_path: '/Users/f/Documents/projects/game/src/a.js', other: '/Users/f/.claude/plans/x.md', not: '/Users/fx/a', same: '/Users/f/Documents/projects/gamekit/a' } }] } };
  const w = toWin(line);
  assert.strictEqual(w.cwd, win.root);
  const inp = w.message.content[0].input;
  assert.strictEqual(inp.file_path, 'C:\\Users\\F\\code\\game/src/a.js');
  assert.strictEqual(inp.other, 'C:\\Users\\F/.claude/plans/x.md');
  assert.strictEqual(inp.not, '/Users/fx/a', 'a longer name is not a match');
  assert.strictEqual(inp.same, 'C:\\Users\\F/Documents/projects/gamekit/a', 'only the home part of a sibling folder moves');
  assert.deepStrictEqual(toMac(w).message.content[0].input.file_path, line.message.content[0].input.file_path);
  // forward-slash spelling of a Windows path is recognised too
  assert.strictEqual(toMac({ p: 'C:/Users/F/code/game/README.md' }).p, '/Users/f/Documents/projects/game/README.md');
  // a metadata line keyed on either computer gets the same key
  const meta = { type: 'last-prompt', note: `${mac.root}/x` };
  assert.strictEqual(lineKeyer(mac.root, mac.home)(meta), lineKeyer(win.root, win.home)(toWin(meta)));
  assert.strictEqual(lineKeyer('/a', '/h')({ uuid: 'u1', x: 1 }), 'u:u1');
  // repeated metadata lines stay apart: by the line before them and by count
  const k = lineKeyer('/a', '/h');
  const seq = [{ type: 'mode', mode: 'default' }, { type: 'mode', mode: 'plan' }, { type: 'mode', mode: 'default' }, { uuid: 'u2' }, { type: 'mode', mode: 'default' }].map(k);
  assert.strictEqual(new Set(seq).size, 5);
  // and a keyer resumed from a saved position gives the same keys
  const k1 = lineKeyer('/a', '/h'); [{ uuid: 'u1' }, { type: 'mode', mode: 'default' }].forEach(k1);
  const k2 = lineKeyer('/a', '/h', JSON.parse(JSON.stringify(k1.state())));
  assert.strictEqual(k2({ type: 'mode', mode: 'default' }), k1({ type: 'mode', mode: 'default' }));
});

test('pairing code and relative paths', () => {
  const a = Buffer.alloc(32, 1).toString('base64'), b = Buffer.alloc(32, 2).toString('base64');
  const c = pairCode(a, b, Buffer.alloc(32, 3), Buffer.alloc(32, 4));
  assert.match(c, /^\d{6}$/);
  assert.notStrictEqual(c, pairCode(a, b, Buffer.alloc(32, 3), Buffer.alloc(32, 5)));
  assert.ok(validRel('0b0c6e1e-0000-4000-8000-000000000000.jsonl'));
  assert.ok(validRel('memory/MEMORY.md'));
  for (const bad of ['../x', 'a/../../b', '/etc/passwd', 'a/b/c/d', '..', '', 'a\\b']) assert.ok(!validRel(bad), bad);
  assert.strictEqual(kindOf('0b0c6e1e-0000-4000-8000-000000000000.jsonl'), 'log');
  assert.strictEqual(kindOf('memory/MEMORY.md'), 'lww');
  assert.strictEqual(kindOf('0b0c6e1e-0000-4000-8000-000000000000/tool-results/x.txt'), 'once');
  for (const bad of ['settings.json', 'memory/x.sh', 'memory/a/b.md', 'x/tool-results/y.txt', '0b0c6e1e-0000-4000-8000-000000000000/other/y.txt']) assert.strictEqual(kindOf(bad), null, bad);
  assert.strictEqual(cleanName('Furkan’s MacBook Pro.local'), 'Furkan-s-MacBook-Pro');
});

const SID = '11111111-2222-4333-8444-555555555555';
function computer(tmp, label, rootRel) {
  const home = path.join(tmp, label);
  const root = path.join(home, rootRel);
  fs.mkdirSync(root, { recursive: true });
  const projectsDir = path.join(home, '.claude', 'projects');
  const dir = path.join(projectsDir, root.replace(/[^a-zA-Z0-9]/g, '-'));
  return { home, root, projectsDir, dir, stateDir: path.join(home, 'state') };
}
const lines = file => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const free = () => new Promise(r => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

test('two computers pair, then a session continues on the other one and comes back', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'csync-'));
  const A = computer(tmp, 'mac', 'Documents/projects/game');
  const B = computer(tmp, 'pc', 'code/game');
  // computer A has a session; B has the project folder but never ran Claude in it
  fs.mkdirSync(A.dir, { recursive: true });
  const t0 = '2026-12-01T10:00:00.000Z';
  const aLines = [
    { type: 'permission-mode', sessionId: SID, mode: 'default' },
    { parentUuid: null, type: 'user', uuid: 'u-1', sessionId: SID, cwd: A.root, timestamp: t0, message: { role: 'user', content: 'fix the jump' } },
    { parentUuid: 'u-1', type: 'assistant', uuid: 'a-1', sessionId: SID, cwd: A.root, timestamp: t0, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: { file_path: path.join(A.root, 'src', 'jump.js') } }] } },
    { type: 'ai-title', aiTitle: 'Fix the jump', sessionId: SID },
  ];
  fs.writeFileSync(path.join(A.dir, `${SID}.jsonl`), aLines.map(l => JSON.stringify(l)).join('\n') + '\n');
  fs.mkdirSync(path.join(A.dir, 'memory'));
  fs.writeFileSync(path.join(A.dir, 'memory', 'MEMORY.md'), '- [Jump](jump.md) — use coyote time\n');
  fs.mkdirSync(path.join(A.dir, SID, 'tool-results'), { recursive: true });
  fs.writeFileSync(path.join(A.dir, SID, 'tool-results', 'b1.txt'), 'big output');

  const noGit = async () => null;
  const [pa, pb] = [await free(), await free()];
  const a = createSync({ home: A.home, projectsDir: A.projectsDir, stateDir: A.stateDir, port: pa, name: 'mac', discovery: false, git: noGit, bind: '127.0.0.1', pullMs: 3600e3, quietMs: 0 });
  const b = createSync({ home: B.home, projectsDir: B.projectsDir, stateDir: B.stateDir, port: pb, name: 'pc', discovery: false, git: noGit, bind: '127.0.0.1', pullMs: 3600e3, quietMs: 0 });
  await a.start(); await b.start();
  try {
    // an unpaired device gets nothing
    const r = await new Promise((res, rej) => { const q = http.request({ host: '127.0.0.1', port: pa, method: 'POST', path: '/rpc', headers: { 'X-From': b.id } }, s => { s.resume(); s.on('end', () => res(s.statusCode)); }); q.on('error', rej); q.end('x'.repeat(40)); });
    assert.strictEqual(r, 403);

    // pairing: B asks, both show the same code, both accept
    const p = await b.pair('127.0.0.1', pa);
    const sa = await a.status();
    assert.strictEqual(sa.requests.length, 1);
    assert.strictEqual(sa.requests[0].code, p.code);
    assert.strictEqual(p.name, 'mac');
    b.confirm(p.id);
    await b.syncNow();
    assert.ok((await b.status()).peers[0].waiting, 'waits until the other computer accepts');
    a.accept(b.id);

    // B links the project to its folder, pulls, and gets the session with its paths
    b.link('dir:game', B.root);
    await b.syncNow();
    const bFile = path.join(B.dir, `${SID}.jsonl`);
    const got = lines(bFile);
    assert.strictEqual(got.length, 4);
    assert.strictEqual(got[1].cwd, B.root);
    assert.strictEqual(got[2].message.content[0].input.file_path, path.join(A.root, 'src', 'jump.js').replace(A.root, B.root));
    assert.strictEqual(fs.readFileSync(path.join(B.dir, 'memory', 'MEMORY.md'), 'utf8'), '- [Jump](jump.md) — use coyote time\n');
    assert.strictEqual(fs.readFileSync(path.join(B.dir, SID, 'tool-results', 'b1.txt'), 'utf8'), 'big output');
    const sb = await b.status();
    assert.strictEqual(sb.peers[0].sessions[0].id, SID);
    assert.strictEqual(sb.peers[0].sessions[0].title, 'Fix the jump');
    assert.strictEqual(sb.peers[0].sessions[0].localRoot, B.root);

    // the session continues on B; A gets only the new lines, with A's paths
    fs.appendFileSync(bFile, JSON.stringify({ parentUuid: 'a-1', type: 'user', uuid: 'u-2', sessionId: SID, cwd: B.root, message: { role: 'user', content: `now ${path.join(B.root, 'README.md')}` } }) + '\n'
      + JSON.stringify({ type: 'ai-title', aiTitle: 'Fix the jump', sessionId: SID }) + '\n');
    await a.syncNow();
    const back = lines(path.join(A.dir, `${SID}.jsonl`));
    assert.strictEqual(back.length, 6, 'the new lines only; a title repeated after a new message is a new line');
    assert.strictEqual(back[4].cwd, A.root);
    assert.strictEqual(back[4].message.content, `now ${path.join(A.root, 'README.md')}`);

    // nothing echoes back
    await b.syncNow(); await a.syncNow(); await b.syncNow();
    assert.strictEqual(lines(bFile).length, 6);
    assert.strictEqual(lines(path.join(A.dir, `${SID}.jsonl`)).length, 6);

    // memory: the newer copy wins
    const mem = path.join(B.dir, 'memory', 'MEMORY.md');
    fs.writeFileSync(mem, '- updated on the pc\n');
    const later = new Date(Date.now() + 5000); fs.utimesSync(mem, later, later);
    await a.syncNow();
    assert.strictEqual(fs.readFileSync(path.join(A.dir, 'memory', 'MEMORY.md'), 'utf8'), '- updated on the pc\n');

    // unpairing on one side ends it on both
    await b.unpair(a.id);
    assert.strictEqual((await a.status()).peers.length, 0);
    assert.strictEqual((await b.status()).peers.length, 0);
  } finally {
    await a.stop(); await b.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a pairing reveal that does not match its commitment is refused', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'csync-'));
  const A = computer(tmp, 'mac', 'p');
  const pa = await free();
  const a = createSync({ home: A.home, projectsDir: A.projectsDir, stateDir: A.stateDir, port: pa, discovery: false, git: async () => null, bind: '127.0.0.1' });
  await a.start();
  try {
    const post = (p, body) => new Promise((res, rej) => { const q = http.request({ host: '127.0.0.1', port: pa, method: 'POST', path: p, headers: { 'Content-Type': 'application/json' } }, s => { let d = ''; s.on('data', c => { d += c; }); s.on('end', () => res({ status: s.statusCode, body: JSON.parse(d) })); }); q.on('error', rej); q.end(JSON.stringify(body)); });
    const { publicKey } = require('crypto').generateKeyPairSync('x25519');
    const pub = publicKey.export({ type: 'spki', format: 'der' });
    const id = require('crypto').createHash('sha256').update(pub).digest('hex').slice(0, 16);
    const commit = require('crypto').createHash('sha256').update(Buffer.concat([pub, Buffer.alloc(32, 7)])).digest('hex');
    assert.strictEqual((await post('/pair/commit', { id: 'ffffffffffffffff', name: 'x', pub: pub.toString('base64'), commit })).status, 400, 'id must match the key');
    assert.strictEqual((await post('/pair/commit', { id, name: 'x', pub: pub.toString('base64'), commit })).status, 200);
    assert.strictEqual((await post('/pair/reveal', { id, nonce: Buffer.alloc(32, 8).toString('base64') })).status, 400);
    assert.strictEqual((await a.status()).requests.length, 0);
  } finally { await a.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('a clone in the same place under the home folder is found without linking', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'csync-'));
  const A = computer(tmp, 'mac', 'Documents/projects/game');
  const B = computer(tmp, 'pc', 'Documents/projects/game');
  fs.mkdirSync(A.dir, { recursive: true });
  fs.writeFileSync(path.join(A.dir, `${SID}.jsonl`), JSON.stringify({ type: 'user', uuid: 'u-1', cwd: A.root, sessionId: SID, message: { role: 'user', content: 'hi' } }) + '\n');
  const [pa, pb] = [await free(), await free()];
  const opts = (X, port, name) => ({ home: X.home, projectsDir: X.projectsDir, stateDir: X.stateDir, port, name, discovery: false, git: async () => null, bind: '127.0.0.1', pullMs: 3600e3, quietMs: 0 });
  const a = createSync(opts(A, pa, 'mac')), b = createSync(opts(B, pb, 'pc'));
  await a.start(); await b.start();
  try {
    const p = await b.pair('127.0.0.1', pa); b.confirm(p.id); a.accept(b.id);
    await b.syncNow();
    assert.strictEqual(lines(path.join(B.dir, `${SID}.jsonl`))[0].cwd, B.root);
  } finally { await a.stop(); await b.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
