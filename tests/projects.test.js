'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { createPortfolio, detect } = require('../lib/projects');
const C = require('../lib/integrations');
const { createSync } = require('../lib/sync');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cproj-'));
const mk = (home, extra = {}) => createPortfolio({ home, configDir: path.join(home, 'conf'), stateDir: path.join(home, 'state'), projectsDir: path.join(home, 'projects'), deviceName: () => 'mac', autoGithub: false, tempPattern: /^\/private\/tmp\//, ...extra });

test('cards: validated, merged newest-wins from a paired computer, numbers shown from it', async () => {
  const home = tmp();
  try {
    const pf = mk(home);
    assert.throws(() => pf.setMeta('git:x/y', { stage: 'shipped' }), /stage is one of/);
    pf.setMeta('git:x/y', { name: 'Game', stage: 'dev', kind: 'game', platforms: 'iOS, android, bad value!' }, 1000);
    // an older card from the PC does not win, a newer one does
    pf.merge('pc', { meta: { 'git:x/y': { name: 'Old', stage: 'idea', updated: 500 } } });
    let [p] = await pf.list({});
    assert.strictEqual(p.name, 'Game');
    assert.deepStrictEqual(p.platforms, ['ios', 'android']);
    pf.merge('pc', { meta: { 'git:x/y': { name: 'Game', stage: 'live', updated: 2000, note: { text: 'v1.2 yayında', at: 2000, by: 'pc' } } }, results: { 'git:x/y': { c1: { ok: true, at: 2000, type: 'steam', metrics: [{ label: 'Playing now', value: '12' }] } } } });
    [p] = await pf.list({});
    assert.strictEqual(p.stage, 'live');
    assert.strictEqual(p.summary.text, 'v1.2 yayında');
    assert.strictEqual(p.resultsFrom, 'pc');
    assert.strictEqual(p.results.c1.metrics[0].value, '12');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('projects of both computers are one card per key; the home folder is not a project', async () => {
  const home = tmp();
  try {
    const pf = mk(home);
    const root = path.join(home, 'code', 'app'); fs.mkdirSync(path.join(root, 'ios'), { recursive: true }); fs.writeFileSync(path.join(root, 'pubspec.yaml'), 'name: app');
    const local = [{ dir: 'd1', root, key: 'git:github.com/me/app', label: 'app', mtime: 100, git: { branch: 'main', dirty: 2 } }, { dir: 'd2', root: home, key: 'dir:home', label: 'home', mtime: 50 }, { dir: 'd3', root: '/private/tmp/x/scratchpad', key: 'dir:scratchpad', label: 'scratchpad', mtime: 40 }, { dir: 'd4', root: path.dirname(root), key: 'dir:code', label: 'code', mtime: 30 }];
    const peers = [{ name: 'pc', online: true, platform: 'win32', projects: [{ key: 'git:github.com/me/app', label: 'app', remoteRoot: 'C:\\Users\\me\\app', last: 300 }, { key: 'dir:tool', label: 'tool', remoteRoot: 'C:\\Users\\me\\tool', last: 10 }, { key: 'dir:me', label: 'me', remoteRoot: 'C:\\Users\\me', last: 5 }, { key: 'dir:system32', label: 'System32', remoteRoot: 'C:\\Windows\\System32', last: 5 }], sessions: [{ project: 'app', title: 'Fix login', mtime: 300 }, { project: 'me', title: 'Home chat', mtime: 9 }] }];
    const list = await pf.list({ local, peers });
    assert.deepStrictEqual(list.map(p => p.key), ['git:github.com/me/app', 'dir:tool']);
    const app = list[0];
    assert.deepStrictEqual(app.where.map(w => w.device), ['mac', 'pc']);
    assert.strictEqual(app.last, 300);
    assert.strictEqual(app.kind, 'app'); assert.ok(app.kindGuessed);
    assert.deepStrictEqual(app.platforms, ['ios']);
    assert.strictEqual(app.sessions[0].title, 'Fix login');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('connection keys stay on disk (600) and never reach the browser; a run keeps its result', async () => {
  const home = tmp();
  try {
    const pf = mk(home, { ctx: { shell: async () => '{"metrics":[{"label":"Levels","value":42}],"lines":[{"label":"Build","text":"ok","tone":"good"}]}' } });
    assert.match(pf.saveConnection('k', { type: 'appstore', fields: { issuer_id: 'i' } }).errors.join(), /Key ID is missing/);
    const { id } = pf.saveConnection('k', { type: 'json', fields: { url: 'https://x.test/a', header: 'Authorization: Bearer SECRET', map: 'Users = a' } });
    const view = pf.connections('k')[0];
    assert.strictEqual(view.fields.header, '••••');
    assert.ok(!JSON.stringify(view).includes('SECRET'));
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(pf.files.conns).mode & 0o777, 0o600);
    // editing without retyping the secret keeps it
    pf.saveConnection('k', { id, fields: { header: '••••', url: 'https://x.test/b' } });
    const raw = JSON.parse(fs.readFileSync(pf.files.conns, 'utf8')).k[0];
    assert.strictEqual(raw.fields.header, 'Authorization: Bearer SECRET');
    assert.strictEqual(raw.fields.url, 'https://x.test/b');
    // a failing connection reports its error, a working one its numbers
    pf.saveConnection('k', { type: 'command', fields: { command: 'stats' } });
    const res = await pf.refresh('k', { root: home });
    const vals = Object.values(res);
    assert.ok(vals.some(r => !r.ok && r.type === 'json'));
    const cmd = vals.find(r => r.type === 'command');
    assert.strictEqual(cmd.metrics[0].value, '42'); assert.strictEqual(cmd.lines[0].tone, 'good');
    // what goes to a paired computer has results but no keys
    const snap = JSON.stringify(pf.snapshot());
    assert.ok(snap.includes('Levels') && !snap.includes('SECRET'));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('summaries come from the latest sessions, in their language', async () => {
  const home = tmp();
  try {
    let asked = '';
    const pf = mk(home, { summarizer: async p => { asked = p; return 'Oyunun mağaza incelemesi bekleniyor.'; } });
    const dir = path.join(home, 'projects', 'd1'); fs.mkdirSync(dir, { recursive: true });
    const lines = [
      { type: 'user', message: { role: 'user', content: 'App Store incelemesine gönder' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Gönderdim, durum: Waiting for Review.' }] } },
      { type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' } },
      { type: 'ai-title', aiTitle: 'Mağaza gönderimi' },
    ];
    fs.writeFileSync(path.join(dir, 's.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
    const s = await pf.summarize('git:x/y', ['d1']);
    assert.strictEqual(s.text, 'Oyunun mağaza incelemesi bekleniyor.');
    assert.match(asked, /Mağaza gönderimi/); assert.match(asked, /Developer: App Store incelemesine gönder/); assert.match(asked, /Assistant: Gönderdim/);
    assert.ok(!asked.includes('/clear'));
    await assert.rejects(pf.summarize('git:none', ['missing']), /no conversations/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a guess of what a folder holds', () => {
  const root = tmp();
  try {
    fs.writeFileSync(path.join(root, 'project.godot'), '');
    fs.writeFileSync(path.join(root, 'export_presets.cfg'), 'platform="Android"\nplatform="iOS"\n');
    assert.deepStrictEqual(detect(root), { kind: 'game', platforms: ['android', 'ios'] });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('App Store Connect tokens are ES256 JWTs that verify with the key', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const jwt = C._test.appleToken({ issuer_id: 'iss', key_id: 'KID', private_key: pem });
  const [h, p, sig] = jwt.split('.');
  const dec = x => JSON.parse(Buffer.from(x.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
  assert.deepStrictEqual(dec(h), { alg: 'ES256', kid: 'KID', typ: 'JWT' });
  assert.strictEqual(dec(p).aud, 'appstoreconnect-v1');
  assert.ok(crypto.verify('SHA256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig.replace(/-/g, '+').replace(/_/g, '/'), 'base64')));
  assert.throws(() => C._test.appleToken({ issuer_id: 'i', key_id: 'k', private_key: 'nope' }), /not a valid \.p8/);
});

test('a signed-in Google user key is exchanged with its refresh token, then cached', async () => {
  const orig = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, opts) => { calls.push({ url, body: String(opts.body) }); return new Response(JSON.stringify({ access_token: 'AT', expires_in: 3600 }), { status: 200 }); };
  try {
    const key = JSON.stringify({ token: 'old', refresh_token: 'RT', client_id: 'CID', client_secret: 'CS', token_uri: 'https://oauth2.example/token' });
    assert.strictEqual(await C._test.googleToken(key, 'scope-a'), 'AT');
    assert.strictEqual(await C._test.googleToken(key, 'scope-a'), 'AT');
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].url, 'https://oauth2.example/token');
    const q = new URLSearchParams(calls[0].body);
    assert.deepStrictEqual([q.get('grant_type'), q.get('refresh_token'), q.get('client_id')], ['refresh_token', 'RT', 'CID']);
    await assert.rejects(C._test.googleToken('{"client_id":"x"}', 'scope-a'), /service account|signed-in user/);
  } finally { globalThis.fetch = orig; }
});

test('paired computers exchange their project cards over the encrypted channel', async () => {
  const dir = tmp();
  const free = () => new Promise(r => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const port = s.address().port; s.close(() => r(port)); }); });
  const [pa, pb] = [await free(), await free()];
  const pfB = mk(path.join(dir, 'pcp'));
  pfB.setMeta('git:x/game', { name: 'Game', stage: 'review' });
  const base = (n, port) => ({ home: path.join(dir, n), projectsDir: path.join(dir, n, 'projects'), stateDir: path.join(dir, n, 'state'), port, name: n, discovery: false, git: async () => null, bind: '127.0.0.1', pullMs: 3600e3 });
  const a = createSync(base('mac', pa)), b = createSync({ ...base('pc', pb), portfolio: async () => pfB.snapshot() });
  await a.start(); await b.start();
  try {
    const p = await a.pair('127.0.0.1', pb); a.confirm(p.id); b.accept(a.id);
    const got = await a.portfolios();
    assert.strictEqual(got.pc.meta['git:x/game'].stage, 'review');
    const pfA = mk(path.join(dir, 'macp'));
    pfA.merge('pc', got.pc);
    assert.strictEqual((await pfA.list({}))[0].stage, 'review');
    assert.deepStrictEqual(await b.portfolios(), {}); // the mac offers none
  } finally { await a.stop(); await b.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('projects are found in code folders and Codex sessions, and a paired computer\'s list shows them', async () => {
  const home = tmp();
  try {
    const code = path.join(home, 'Documents', 'projects');
    fs.mkdirSync(path.join(code, 'shop', '.git'), { recursive: true });
    fs.mkdirSync(path.join(code, 'notes'), { recursive: true }); // neither git nor a known project: skipped
    fs.mkdirSync(path.join(home, 'work', 'api'), { recursive: true }); fs.writeFileSync(path.join(home, 'work', 'api', 'go.mod'), 'module x');
    const cx = path.join(home, '.codex', 'sessions', '2026', '12', '06'); fs.mkdirSync(cx, { recursive: true });
    fs.writeFileSync(path.join(cx, 'rollout-1.jsonl'), JSON.stringify({ type: 'session_meta', payload: { cwd: path.join(home, 'work', 'api') } }) + '\n');
    const pf = mk(home);
    const found = await pf.discover();
    assert.deepStrictEqual(found.map(p => p.label).sort(), ['api', 'shop']);
    // the PC sends its own list with its cards; the same key is one card with both computers
    pf.merge('pc', { platform: 'win32', meta: {}, projects: [{ key: 'dir:shop', label: 'shop', root: 'C:\\code\\shop', last: 5 }, { key: 'dir:game', label: 'game', root: 'C:\\code\\game', last: 9 }, { key: 'dir:tmp', label: 'tmp', root: 'C:\\Users\\me\\AppData\\Local\\Temp\\x', last: 1 }] });
    const list = await pf.list({ found, peers: [{ name: 'pc', online: true, platform: 'win32', projects: [] }] });
    const shop = list.find(p => p.key === 'dir:shop');
    assert.deepStrictEqual(shop.where.map(w => w.device), ['mac', 'pc']);
    assert.ok(list.some(p => p.key === 'dir:game' && p.where[0].online));
    assert.ok(!list.some(p => p.key === 'dir:tmp'));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a project can be a part of another (backend, web…); loops and unknown targets are ignored', async () => {
  const home = tmp();
  try {
    const pf = mk(home);
    pf.setMeta('dir:app', { name: 'App' });
    pf.setMeta('dir:api', { partOf: 'dir:app' });
    pf.setMeta('dir:web', { partOf: 'dir:api' }); // a part of a part belongs to the top
    pf.setMeta('dir:x', { partOf: 'dir:y' }); pf.setMeta('dir:y', { partOf: 'dir:x' });
    pf.setMeta('dir:z', { partOf: 'dir:nowhere' });
    assert.throws(() => pf.setMeta('dir:app', { partOf: 'dir:app' }), /part of itself/);
    assert.throws(() => pf.setMeta('dir:app', { partOf: 'nope' }), /key of another project/);
    const by = Object.fromEntries((await pf.list({})).map(p => [p.key, p.partOf]));
    assert.deepStrictEqual(by, { 'dir:app': '', 'dir:api': 'dir:app', 'dir:web': 'dir:app', 'dir:x': '', 'dir:y': '', 'dir:z': '' });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('App Store: a key without sales access says so instead of showing zero downloads', async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const cfg = { issuer_id: 'iss', key_id: 'KID', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), app_id: '123', vendor_number: '999' };
  const orig = globalThis.fetch;
  globalThis.fetch = async url => (String(url).includes('/salesReports')
    ? new Response('{"errors":[{"status":"403"}]}', { status: 403 })
    : new Response(JSON.stringify({ data: [] }), { status: 200 }));
  try {
    const out = await C.CONNECTORS.find(c => c.id === 'appstore').run(cfg, C.defaultCtx());
    assert.ok(!out.metrics.some(m => /Downloads/.test(m.label)));
    assert.ok(out.lines.some(l => l.label === 'Sales' && /Sales, Finance or Admin/.test(l.text)));
  } finally { globalThis.fetch = orig; }
});

test('App Store: sales reports are asked for as gzip and counted for the app', async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const cfg = { issuer_id: 'iss', key_id: 'KID', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), app_id: '123', vendor_number: '999' };
  const tsv = 'Apple Identifier\tParent Identifier\tProduct Type Identifier\tUnits\tDeveloper Proceeds\tCurrency of Proceeds\n123\t\t1F\t2\t0\tUSD\n123\t\t7F\t5\t0\tUSD\n456\t\t1F\t9\t0\tUSD\n';
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (!String(url).includes('/salesReports')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (opts.headers.Accept !== 'application/a-gzip') return new Response('{}', { status: 406 });
    return new Response(require('zlib').gzipSync(tsv), { status: 200 });
  };
  try {
    const out = await C.CONNECTORS.find(c => c.id === 'appstore').run(cfg, C.defaultCtx());
    assert.strictEqual(out.metrics.find(m => /Downloads/.test(m.label)).value, '14');
  } finally { globalThis.fetch = orig; }
});
