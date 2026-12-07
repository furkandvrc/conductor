'use strict';
// Connections of a project to the services it ships through (stores, analytics, payments, errors,
// hosting). Each connector reads a few numbers and states with the user's own keys; the keys stay
// in ~/.config/conductor/integrations.json (mode 600) on the computer they were entered on.
//
// A connector: { id, label, group, fields: [{ key, label, secret?, optional?, placeholder?, multiline? }],
//   help, run(cfg, ctx) → { metrics: [{ label, value, sub?, tone? }], lines: [{ label, text, tone? }] } }
// tone: good | warn | bad (how the dashboard colours it). Errors are thrown with a message that says
// what to fix.
const crypto = require('crypto');
const zlib = require('zlib');
const { execFile } = require('child_process');

const UA = 'conductor-dashboard';
const NF = new Intl.NumberFormat('en-US');
const money = (v, cur = 'USD') => { try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: v >= 1000 ? 0 : 2 }).format(v); } catch { return `${NF.format(Math.round(v))} ${cur}`; } };
const ymd = d => d.toISOString().slice(0, 10);
const daysAgo = n => new Date(Date.now() - n * 86400e3);
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

async function http(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, Accept: 'application/json', ...(opts.headers || {}) }, signal: AbortSignal.timeout(opts.timeout || 20000) });
  if (opts.raw) return r;
  const text = await r.text();
  let body = null; try { body = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) {
    const msg = body && (body.error_description || (body.error && (body.error.message || body.error)) || (body.errors && body.errors[0] && (body.errors[0].detail || body.errors[0].title)) || body.message || body.detail);
    const e = new Error(`${r.status} ${typeof msg === 'string' ? msg : text.slice(0, 200) || r.statusText}`);
    e.status = r.status; throw e;
  }
  return body;
}

// ── Google service accounts (Play, Analytics): signed JWT → access token, cached per scope ──
const gTokens = new Map();
async function googleToken(json, scope) {
  let sa; try { sa = typeof json === 'string' ? JSON.parse(json) : json; } catch { throw new Error('the service account key is not valid JSON (paste the whole .json file)'); }
  // A signed-in user's key (gcloud application-default credentials, or an OAuth token file with a
  // refresh token) works too: it reaches what that Google account can see, within its own scopes.
  const user = sa && !sa.client_email && sa.refresh_token && sa.client_id && sa.client_secret;
  if (!sa || (!user && (!sa.client_email || !sa.private_key))) throw new Error('the key needs client_email and private_key (a service account), or client_id, client_secret and refresh_token (a signed-in user)');
  const k = (user ? 'user:' + crypto.createHash('sha256').update(sa.refresh_token).digest('hex') : sa.client_email) + ' ' + scope, c = gTokens.get(k);
  if (c && c.exp > Date.now() + 60e3) return c.token;
  if (user) {
    const r = await http(sa.token_uri || 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: sa.refresh_token, client_id: sa.client_id, client_secret: sa.client_secret }).toString() });
    gTokens.set(k, { token: r.access_token, exp: Date.now() + (r.expires_in || 3600) * 1000 });
    return r.access_token;
  }
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64u(JSON.stringify({ iss: sa.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }))}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key);
  const r = await http('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${unsigned}.${b64u(sig)}` });
  gTokens.set(k, { token: r.access_token, exp: Date.now() + (r.expires_in || 3600) * 1000 });
  return r.access_token;
}

// ── App Store Connect: ES256 JWT from the .p8 key ──
function appleToken(cfg) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64u(JSON.stringify({ alg: 'ES256', kid: cfg.key_id.trim(), typ: 'JWT' }))}.${b64u(JSON.stringify({ iss: cfg.issuer_id.trim(), iat: now, exp: now + 1100, aud: 'appstoreconnect-v1' }))}`;
  let sig;
  try { sig = crypto.sign('SHA256', Buffer.from(unsigned), { key: cfg.private_key.trim(), dsaEncoding: 'ieee-p1363' }); }
  catch { throw new Error('the private key is not a valid .p8 key (paste the whole file, BEGIN and END lines included)'); }
  return `${unsigned}.${b64u(sig)}`;
}
// Reports come gzipped: Apple answers 406 to them when the request asks for JSON.
const asc = (cfg, p, raw) => http(`https://api.appstoreconnect.apple.com${p}`, { headers: { Authorization: `Bearer ${appleToken(cfg)}`, ...(raw ? { Accept: 'application/a-gzip' } : {}) }, raw });

// Store states said in words, with how worried to be.
const ASC_STATE = {
  READY_FOR_SALE: ['live', 'good'], READY_FOR_DISTRIBUTION: ['live', 'good'], PROCESSING_FOR_DISTRIBUTION: ['processing', ''],
  WAITING_FOR_REVIEW: ['waiting for review', 'warn'], IN_REVIEW: ['in review', 'warn'], PENDING_DEVELOPER_RELEASE: ['approved, waiting for you to release', 'warn'],
  PENDING_APPLE_RELEASE: ['approved, releasing', ''], ACCEPTED: ['approved', 'good'], REJECTED: ['rejected', 'bad'], METADATA_REJECTED: ['metadata rejected', 'bad'],
  DEVELOPER_REJECTED: ['pulled back by you', 'warn'], PREPARE_FOR_SUBMISSION: ['preparing', ''], INVALID_BINARY: ['invalid binary', 'bad'],
  DEVELOPER_REMOVED_FROM_SALE: ['removed from sale', 'bad'], REMOVED_FROM_SALE: ['removed from sale', 'bad'], REPLACED_WITH_NEW_VERSION: ['replaced', ''],
};

function avg(list) { return list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0; }
function getPath(o, p) { return String(p).split('.').reduce((x, k) => (x == null ? x : x[/^\d+$/.test(k) ? Number(k) : k]), o); }

const CONNECTORS = [
  {
    id: 'github', label: 'GitHub', group: 'code',
    help: 'Uses the GitHub CLI you are signed in to (gh auth login). Projects whose git remote is on GitHub get it by themselves.',
    fields: [{ key: 'repo', label: 'Repository', placeholder: 'owner/name', optional: true }],
    async run(cfg, ctx) {
      const repo = (cfg.repo || ctx.githubRepo || '').trim();
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('give the repository as owner/name');
      const gh = p => ctx.gh(['api', p]);
      const r = JSON.parse(await gh(`repos/${repo}`));
      const out = { metrics: [], lines: [] };
      const prs = JSON.parse(await gh(`search/issues?q=repo:${repo}+is:pr+is:open&per_page=1`).catch(() => '{"total_count":null}'));
      out.metrics.push({ label: 'Open issues', value: NF.format(Math.max(0, r.open_issues_count - (prs.total_count || 0))) });
      if (prs.total_count != null) out.metrics.push({ label: 'Open PRs', value: NF.format(prs.total_count) });
      if (!r.private || r.stargazers_count) out.metrics.push({ label: 'Stars', value: NF.format(r.stargazers_count) });
      const runs = JSON.parse(await gh(`repos/${repo}/actions/runs?per_page=1&branch=${encodeURIComponent(r.default_branch)}`).catch(() => '{}'));
      const run = runs.workflow_runs && runs.workflow_runs[0];
      if (run) out.lines.push({ label: 'CI', text: `${run.name}: ${run.status === 'completed' ? run.conclusion : run.status}`, tone: run.conclusion === 'success' ? 'good' : run.conclusion === 'failure' ? 'bad' : '' });
      const rel = JSON.parse(await gh(`repos/${repo}/releases/latest`).catch(() => 'null'));
      if (rel && rel.tag_name) out.lines.push({ label: 'Latest release', text: `${rel.tag_name}, ${ymd(new Date(rel.published_at || rel.created_at))}` });
      return out;
    },
  },
  {
    id: 'appstore', label: 'App Store Connect', group: 'store',
    help: 'App Store Connect → Users and Access → Integrations → App Store Connect API: create a key (role Sales, or App Manager for review states), download the .p8. The app id is the number in the app\'s App Store Connect URL. The vendor number (Payments and Financial Reports) adds downloads and proceeds.',
    fields: [
      { key: 'issuer_id', label: 'Issuer ID' }, { key: 'key_id', label: 'Key ID' },
      { key: 'private_key', label: 'Private key (.p8)', secret: true, multiline: true, placeholder: '-----BEGIN PRIVATE KEY-----' },
      { key: 'app_id', label: 'App ID', placeholder: '1234567890' }, { key: 'vendor_number', label: 'Vendor number', optional: true },
    ],
    async run(cfg) {
      const id = String(cfg.app_id || '').trim();
      if (!/^\d+$/.test(id)) throw new Error('the app id is the number in the app\'s App Store Connect URL');
      const out = { metrics: [], lines: [] };
      const app = await asc(cfg, `/v1/apps/${id}`);
      const sku = app && app.data && app.data.attributes && app.data.attributes.sku;
      const v = await asc(cfg, `/v1/apps/${id}/appStoreVersions?limit=4`);
      const seen = new Set();
      for (const x of (v.data || [])) {
        const a = x.attributes || {}, st = a.appStoreState || a.appVersionState || '';
        const key = (a.platform || '') + st;
        if (seen.has(key) && st === 'READY_FOR_SALE') continue;
        seen.add(key);
        const [word, tone] = ASC_STATE[st] || [st.toLowerCase().replace(/_/g, ' '), ''];
        out.lines.push({ label: `App Store ${a.versionString || ''}`.trim(), text: word + (a.platform && a.platform !== 'IOS' ? ` (${a.platform.toLowerCase()})` : ''), tone });
        if (out.lines.length >= 2) break;
      }
      const rv = await asc(cfg, `/v1/apps/${id}/customerReviews?sort=-createdDate&limit=100`).catch(() => null);
      const reviews = (rv && rv.data || []).map(x => x.attributes || {});
      if (reviews.length) {
        out.metrics.push({ label: 'Rating', value: avg(reviews.map(r => r.rating)).toFixed(1) + ' ★', sub: `last ${reviews.length} reviews` });
        const r = reviews[0];
        out.lines.push({ label: 'Latest review', text: `${'★'.repeat(r.rating || 0)} ${(r.title || r.body || '').slice(0, 90)}`, tone: r.rating <= 2 ? 'bad' : '' });
      }
      if (cfg.vendor_number) {
        // Daily sales summaries of the last 7 days (each a gzipped TSV; days without sales are 404).
        let units = 0, denied = 0, read = 0, failed = 0; const proceeds = {};
        await Promise.all([...Array(7)].map(async (_, i) => {
          const day = ymd(daysAgo(i + 2));
          const q = `filter[frequency]=DAILY&filter[reportType]=SALES&filter[reportSubType]=SUMMARY&filter[vendorNumber]=${encodeURIComponent(cfg.vendor_number.trim())}&filter[reportDate]=${day}&filter[version]=1_1`;
          const r = await asc(cfg, `/v1/salesReports?${q}`, true).catch(() => null);
          if (r && (r.status === 401 || r.status === 403)) denied++;
          else if (r && !r.ok && r.status !== 404) failed = r.status;
          if (!r || !r.ok) return;
          read++;
          const tsv = zlib.gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8').trim().split('\n').map(l => l.split('\t'));
          const hd = tsv.shift() || [], col = n => hd.indexOf(n);
          const [cId, cParent, cType, cUnits, cProc, cCur] = ['Apple Identifier', 'Parent Identifier', 'Product Type Identifier', 'Units', 'Developer Proceeds', 'Currency of Proceeds'].map(col);
          for (const row of tsv) {
            const mine = row[cId] === id || (sku && row[cParent] === sku);
            if (!mine) continue;
            const u = Number(row[cUnits]) || 0;
            if (row[cId] === id && /^(1|1F|1T|F1|1E|1EP|1EU)$/.test(row[cType])) units += u;
            const p = (Number(row[cProc]) || 0) * u;
            if (p) proceeds[row[cCur]] = (proceeds[row[cCur]] || 0) + p;
          }
        }));
        // A key without the Sales role gets 403 for every day: say so instead of showing zero sales.
        if (denied && !read) out.lines.push({ label: 'Sales', text: 'this key cannot read sales reports: use a key with the Sales, Finance or Admin role', tone: 'warn' });
        else if (failed && !read) out.lines.push({ label: 'Sales', text: `sales reports could not be read (${failed})`, tone: 'warn' });
        else {
          out.metrics.push({ label: 'Downloads, 7 days', value: NF.format(units) });
          const cur = Object.entries(proceeds).sort((a, b) => b[1] - a[1]);
          out.metrics.push({ label: 'Proceeds, 7 days', value: cur.length ? cur.slice(0, 2).map(([c, v]) => money(v, c)).join(' + ') : money(0) });
        }
      }
      return out;
    },
  },
  {
    id: 'googleplay', label: 'Google Play', group: 'store',
    help: 'Google Cloud: create a service account and a JSON key; in Play Console → Users and permissions, invite its email with "View app information". Shows each track\'s release and recent reviews.',
    fields: [{ key: 'service_account', label: 'Service account key (JSON)', secret: true, multiline: true, placeholder: '{ "type": "service_account", … }' }, { key: 'package', label: 'Package name', placeholder: 'com.example.app' }],
    async run(cfg) {
      const pkg = String(cfg.package || '').trim();
      if (!/^[\w.]+$/.test(pkg)) throw new Error('give the package name, e.g. com.example.app');
      const token = await googleToken(cfg.service_account, 'https://www.googleapis.com/auth/androidpublisher');
      const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}`, H = { Authorization: `Bearer ${token}` };
      const out = { metrics: [], lines: [] };
      const edit = await http(`${base}/edits`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: '{}' });
      try {
        const tr = await http(`${base}/edits/${edit.id}/tracks`, { headers: H });
        const order = ['production', 'beta', 'alpha', 'internal'];
        for (const t of (tr.tracks || []).sort((a, b) => (order.indexOf(a.track) + 1 || 9) - (order.indexOf(b.track) + 1 || 9))) {
          const r = (t.releases || []).find(x => x.status !== 'draft') || (t.releases || [])[0];
          if (!r) continue;
          const st = { completed: ['live', 'good'], inProgress: [`rolling out${r.userFraction ? ` to ${Math.round(r.userFraction * 100)}%` : ''}`, 'warn'], halted: ['halted', 'bad'], draft: ['draft', ''] }[r.status] || [r.status, ''];
          out.lines.push({ label: `Play ${t.track}`, text: `${r.name || (r.versionCodes || []).join(', ')}: ${st[0]}`, tone: t.track === 'production' ? st[1] : '' });
        }
      } finally { await http(`${base}/edits/${edit.id}`, { method: 'DELETE', headers: H }).catch(() => {}); }
      const rv = await http(`${base}/reviews?maxResults=100`, { headers: H }).catch(() => null);
      const rs = (rv && rv.reviews || []).map(r => (r.comments || []).map(c => c.userComment).find(Boolean)).filter(Boolean);
      if (rs.length) {
        out.metrics.push({ label: 'Rating', value: avg(rs.map(r => r.starRating)).toFixed(1) + ' ★', sub: `${rs.length} reviews this week` });
        out.lines.push({ label: 'Latest review', text: `${'★'.repeat(rs[0].starRating || 0)} ${(rs[0].text || '').trim().slice(0, 90)}`, tone: rs[0].starRating <= 2 ? 'bad' : '' });
      }
      return out;
    },
  },
  {
    id: 'firebase', label: 'Firebase / Google Analytics', group: 'analytics',
    help: 'User counts from the Google Analytics property linked to the Firebase project (Firebase → Project settings → Integrations → Google Analytics shows the property id). Give a service account Viewer access to the property in Google Analytics → Admin → Property access management, or paste a signed-in user\'s key instead (gcloud auth application-default login --scopes=https://www.googleapis.com/auth/analytics.readonly, then the file it names).',
    fields: [{ key: 'service_account', label: 'Service account or user key (JSON)', secret: true, multiline: true }, { key: 'property_id', label: 'GA4 property ID', placeholder: '123456789' }],
    async run(cfg) {
      const prop = String(cfg.property_id || '').trim();
      if (!/^\d+$/.test(prop)) throw new Error('the property id is a number (Google Analytics → Admin → Property details)');
      const token = await googleToken(cfg.service_account, 'https://www.googleapis.com/auth/analytics.readonly');
      const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, base = `https://analyticsdata.googleapis.com/v1beta/properties/${prop}`;
      const rep = await http(`${base}:runReport`, { method: 'POST', headers: H, body: JSON.stringify({ dateRanges: [{ startDate: '27daysAgo', endDate: 'today' }, { startDate: '0daysAgo', endDate: 'today' }], metrics: [{ name: 'activeUsers' }, { name: 'newUsers' }] }) });
      const val = (i, m) => Number(((rep.rows || [])[i] || { metricValues: [] }).metricValues[m]?.value || 0);
      // with two date ranges the rows are per range ("date_range_0" first)
      const rows = (rep.rows || []).slice().sort((a, b) => String((a.dimensionValues || [{}])[0].value).localeCompare(String((b.dimensionValues || [{}])[0].value)));
      rep.rows = rows;
      const out = { metrics: [{ label: 'Active users, 28 days', value: NF.format(val(0, 0)) }, { label: 'New users, 28 days', value: NF.format(val(0, 1)) }, { label: 'Active today', value: NF.format(val(1, 0)) }], lines: [] };
      const rt = await http(`${base}:runRealtimeReport`, { method: 'POST', headers: H, body: JSON.stringify({ metrics: [{ name: 'activeUsers' }] }) }).catch(() => null);
      if (rt) out.metrics.push({ label: 'Right now', value: NF.format(Number(((rt.rows || [])[0] || { metricValues: [{}] }).metricValues[0].value || 0)), sub: 'last 30 min' });
      return out;
    },
  },
  {
    id: 'adapty', label: 'Adapty', group: 'revenue',
    help: 'Adapty → App settings → General: the secret API key (secret_live_…). Reads the analytics export API: revenue, MRR, active subscriptions, trials and installs of the last 30 days.',
    fields: [{ key: 'secret_key', label: 'Secret API key', secret: true, placeholder: 'secret_live_…' }],
    async run(cfg) {
      const key = String(cfg.secret_key || '').trim();
      if (!key) throw new Error('give the secret API key');
      const date = [ymd(daysAgo(30)), ymd(new Date())];
      const one = async chart => {
        // Adapty allows 2 requests per second per app
        const r = await http('https://api-admin.adapty.io/api/v1/client-api/metrics/analytics/', { method: 'POST', headers: { Authorization: `Api-Key ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ chart_id: chart, filters: { date }, period_unit: 'month' }) });
        return (r && r.data) || {};
      };
      const out = { metrics: [], lines: [] };
      const charts = [['revenue', 'Revenue, 30 days', 'revenue'], ['mrr', 'MRR', 'mrr'], ['subscriptions_active', 'Active subscriptions', null], ['trials_active', 'Active trials', null], ['installs', 'Installs, 30 days', null]];
      for (const [chart, label, prefer] of charts) {
        let d; try { d = await one(chart); } catch (e) { if (e.status === 401 || e.status === 403) throw new Error('Adapty refused the key (use the secret key, not the public SDK key)'); continue; }
        const m = (prefer && d[prefer]) || Object.values(d)[0];
        if (!m || m.value == null) continue;
        out.metrics.push({ label, value: /usd|eur|gbp|try/i.test(m.unit || '') ? money(Number(m.value), m.unit.toUpperCase()) : NF.format(Math.round(Number(m.value))) });
        await new Promise(r => setTimeout(r, 550));
      }
      if (!out.metrics.length) throw new Error('Adapty returned no data for the last 30 days');
      return out;
    },
  },
  {
    id: 'revenuecat', label: 'RevenueCat', group: 'revenue',
    help: 'RevenueCat → Project settings → API keys: a v2 secret key with "charts_metrics:overview:read". The project id is in the project\'s URL (proj…).',
    fields: [{ key: 'secret_key', label: 'Secret key (v2)', secret: true, placeholder: 'sk_…' }, { key: 'project_id', label: 'Project ID', placeholder: 'proj1ab2c3d4' }],
    async run(cfg) {
      const H = { Authorization: `Bearer ${String(cfg.secret_key || '').trim()}` };
      const r = await http(`https://api.revenuecat.com/v2/projects/${encodeURIComponent(String(cfg.project_id || '').trim())}/metrics/overview?currency=USD`, { headers: H });
      const out = { metrics: [], lines: [] };
      const pick = ['revenue', 'mrr', 'active_subscriptions', 'active_trials', 'active_users', 'new_customers'];
      const ms = (r.metrics || []).sort((a, b) => (pick.indexOf(a.id) + 1 || 99) - (pick.indexOf(b.id) + 1 || 99));
      for (const m of ms.slice(0, 6)) out.metrics.push({ label: m.name || m.id, value: /\$|usd/i.test(m.unit || '') ? money(Number(m.value), r.currency || 'USD') : NF.format(Number(m.value)), sub: m.period === 'P28D' ? '28 days' : '' });
      return out;
    },
  },
  {
    id: 'stripe', label: 'Stripe', group: 'revenue',
    help: 'Stripe → Developers → API keys: a restricted key with read access to Charges (rk_live_…). Sums successful charges of the last 30 days.',
    fields: [{ key: 'secret_key', label: 'Restricted key', secret: true, placeholder: 'rk_live_…' }],
    async run(cfg) {
      const H = { Authorization: `Bearer ${String(cfg.secret_key || '').trim()}` };
      const since = Math.floor(daysAgo(30).getTime() / 1000);
      const sum = {}; let n = 0, after = '';
      for (let page = 0; page < 10; page++) {
        const r = await http(`https://api.stripe.com/v1/charges?limit=100&created[gte]=${since}${after ? `&starting_after=${after}` : ''}`, { headers: H });
        for (const c of r.data || []) { if (c.paid && c.status === 'succeeded') { const net = (c.amount - (c.amount_refunded || 0)) / 100; sum[c.currency.toUpperCase()] = (sum[c.currency.toUpperCase()] || 0) + net; n++; } }
        if (!r.has_more || !r.data.length) break;
        after = r.data[r.data.length - 1].id;
      }
      const cur = Object.entries(sum).sort((a, b) => b[1] - a[1]);
      return { metrics: [{ label: 'Revenue, 30 days', value: cur.length ? cur.slice(0, 2).map(([c, v]) => money(v, c)).join(' + ') : money(0) }, { label: 'Payments, 30 days', value: NF.format(n) }], lines: [] };
    },
  },
  {
    id: 'sentry', label: 'Sentry', group: 'errors',
    help: 'Sentry → Settings → Auth tokens: a token with project:read and event:read. Counts unresolved issues and the ones seen in the last 24 hours.',
    fields: [{ key: 'token', label: 'Auth token', secret: true }, { key: 'org', label: 'Organization slug' }, { key: 'project', label: 'Project slug' }, { key: 'host', label: 'Host', optional: true, placeholder: 'sentry.io' }],
    async run(cfg) {
      const host = (cfg.host || 'sentry.io').replace(/^https?:\/\//, '').replace(/\/$/, '');
      const H = { Authorization: `Bearer ${String(cfg.token || '').trim()}` };
      const q = (query, period) => http(`https://${host}/api/0/projects/${encodeURIComponent(cfg.org)}/${encodeURIComponent(cfg.project)}/issues/?query=${encodeURIComponent(query)}&statsPeriod=${period}&limit=100`, { headers: H });
      const [open, day] = await Promise.all([q('is:unresolved', '14d'), q('is:unresolved', '24h')]);
      const c = l => (l.length >= 100 ? '100+' : NF.format(l.length));
      const top = day[0];
      return { metrics: [{ label: 'Unresolved, 14 days', value: c(open), tone: open.length ? 'warn' : 'good' }, { label: 'Seen today', value: c(day), tone: day.length ? 'bad' : 'good' }], lines: top ? [{ label: 'Top issue', text: `${top.title} (${NF.format(Number(top.count) || 0)} events)`.slice(0, 110), tone: 'bad' }] : [] };
    },
  },
  {
    id: 'vercel', label: 'Vercel', group: 'hosting',
    help: 'Vercel → Account settings → Tokens. The project id is under the project\'s Settings → General. Add the team id for team projects.',
    fields: [{ key: 'token', label: 'Token', secret: true }, { key: 'project_id', label: 'Project ID', placeholder: 'prj_…' }, { key: 'team_id', label: 'Team ID', optional: true }],
    async run(cfg) {
      const team = cfg.team_id ? `&teamId=${encodeURIComponent(cfg.team_id)}` : '';
      const r = await http(`https://api.vercel.com/v6/deployments?projectId=${encodeURIComponent(cfg.project_id)}&limit=5${team}`, { headers: { Authorization: `Bearer ${String(cfg.token || '').trim()}` } });
      const ds = r.deployments || [];
      const prod = ds.find(d => d.target === 'production') || ds[0];
      const tone = s => (s === 'READY' ? 'good' : s === 'ERROR' || s === 'CANCELED' ? 'bad' : 'warn');
      return { metrics: [], lines: [prod && { label: 'Production', text: `${(prod.state || prod.readyState || '').toLowerCase()}, ${prod.url ? 'https://' + prod.url : ''}`, tone: tone(prod.state || prod.readyState) }, ds[0] && ds[0] !== prod && { label: 'Latest deploy', text: (ds[0].state || ds[0].readyState || '').toLowerCase(), tone: tone(ds[0].state || ds[0].readyState) }].filter(Boolean) };
    },
  },
  {
    id: 'steam', label: 'Steam', group: 'store',
    help: 'Public numbers of a released Steam game: players right now and the review score. Only the app id is needed.',
    fields: [{ key: 'app_id', label: 'App ID', placeholder: '730' }],
    async run(cfg) {
      const id = String(cfg.app_id || '').trim();
      if (!/^\d+$/.test(id)) throw new Error('the app id is the number in the store page URL');
      const [pl, rv, ad] = await Promise.all([
        http(`https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid=${id}`).catch(() => null),
        http(`https://store.steampowered.com/appreviews/${id}?json=1&language=all&purchase_type=all&num_per_page=0`).catch(() => null),
        http(`https://store.steampowered.com/api/appdetails?appids=${id}&filters=basic,recommendations,release_date`).catch(() => null),
      ]);
      const out = { metrics: [], lines: [] };
      const det = ad && ad[id] && ad[id].success ? ad[id].data : null;
      if (det && det.release_date) out.lines.push({ label: 'Steam', text: det.release_date.coming_soon ? `coming soon${det.release_date.date ? ', ' + det.release_date.date : ''}` : `released ${det.release_date.date || ''}`.trim(), tone: det.release_date.coming_soon ? '' : 'good' });
      if (pl && pl.response && pl.response.player_count != null) out.metrics.push({ label: 'Playing now', value: NF.format(pl.response.player_count) });
      const s = rv && rv.query_summary;
      if (s && s.total_reviews) {
        out.metrics.push({ label: 'Reviews', value: NF.format(s.total_reviews), sub: `${Math.round(s.total_positive / s.total_reviews * 100)}% positive` });
        out.lines.push({ label: 'Steam reviews', text: s.review_score_desc, tone: s.review_score >= 7 ? 'good' : s.review_score <= 4 ? 'bad' : 'warn' });
      }
      if (!(s && s.total_reviews) && det && det.recommendations) out.metrics.push({ label: 'Recommendations', value: NF.format(det.recommendations.total) });
      if (!out.metrics.length && !out.lines.length) throw new Error('no public data for this app id');
      return out;
    },
  },
  {
    id: 'itchio', label: 'itch.io', group: 'store',
    help: 'itch.io → Settings → API keys. Views, downloads and purchases of your game (the one whose title you give, or all).',
    fields: [{ key: 'api_key', label: 'API key', secret: true }, { key: 'title', label: 'Game title', optional: true }],
    async run(cfg) {
      const r = await http(`https://itch.io/api/1/${encodeURIComponent(String(cfg.api_key || '').trim())}/my-games`);
      if (r.errors) throw new Error(r.errors.join(', '));
      const gs = (r.games || []).filter(g => !cfg.title || g.title.toLowerCase().includes(cfg.title.toLowerCase()));
      if (!gs.length) throw new Error('no game with that title on the account');
      const s = k => gs.reduce((a, g) => a + (g[k] || 0), 0);
      return { metrics: [{ label: 'Views', value: NF.format(s('views_count')) }, { label: 'Downloads', value: NF.format(s('downloads_count')) }, { label: 'Purchases', value: NF.format(s('purchases_count')) }], lines: gs.length === 1 ? [{ label: 'itch.io', text: gs[0].published ? 'published' : 'draft', tone: gs[0].published ? 'good' : '' }] : [] };
    },
  },
  {
    id: 'json', label: 'Any JSON API', group: 'custom',
    help: 'Any service that answers JSON: give the URL, an optional header (e.g. Authorization: Bearer …) and which fields to show, as "Label = path.to.value", one per line.',
    fields: [{ key: 'url', label: 'URL', placeholder: 'https://api.example.com/stats' }, { key: 'header', label: 'Header', secret: true, optional: true, placeholder: 'Authorization: Bearer …' }, { key: 'map', label: 'Fields', multiline: true, placeholder: 'Users = data.users\nRevenue = data.revenue' }],
    async run(cfg) {
      if (!/^https:\/\//.test(cfg.url || '')) throw new Error('give an https URL');
      const H = {};
      if (cfg.header) { const i = cfg.header.indexOf(':'); if (i > 0) H[cfg.header.slice(0, i).trim()] = cfg.header.slice(i + 1).trim(); }
      const body = await http(cfg.url, { headers: H });
      const metrics = String(cfg.map || '').split('\n').map(l => l.split('=')).filter(p => p.length >= 2).map(([l, p]) => {
        const v = getPath(body, p.trim());
        return { label: l.trim(), value: typeof v === 'number' ? NF.format(v) : v == null ? '–' : String(v).slice(0, 40) };
      });
      return { metrics, lines: [] };
    },
  },
  {
    id: 'command', label: 'Command', group: 'custom',
    help: 'A command run in the project folder on this computer (PowerShell on Windows). It prints JSON {"metrics":[{"label","value"}],"lines":[{"label","text"}]} or "Label: value" lines. Good for a script Claude writes for this project.',
    fields: [{ key: 'command', label: 'Command', placeholder: 'node scripts/stats.js' }],
    async run(cfg, ctx) {
      if (!ctx.root) throw new Error('this project has no folder on this computer');
      const text = await ctx.shell(String(cfg.command || ''), ctx.root);
      try { const j = JSON.parse(text); return { metrics: (j.metrics || []).slice(0, 8).map(m => ({ label: String(m.label), value: String(m.value), sub: m.sub ? String(m.sub) : '', tone: m.tone || '' })), lines: (j.lines || []).slice(0, 6).map(l => ({ label: String(l.label), text: String(l.text), tone: l.tone || '' })) }; } catch {}
      return { metrics: text.split('\n').map(l => l.match(/^\s*([^:]{1,40}):\s*(.+)$/)).filter(Boolean).slice(0, 8).map(m => ({ label: m[1].trim(), value: m[2].trim().slice(0, 40) })), lines: [] };
    },
  },
];

const byId = id => CONNECTORS.find(c => c.id === id);
// What the browser may see of a connection: every field except secrets, which only say whether they are set.
function publicView(conn) {
  const c = byId(conn.type);
  const fields = {};
  for (const f of (c ? c.fields : [])) fields[f.key] = f.secret ? (conn.fields && conn.fields[f.key] ? '••••' : '') : (conn.fields && conn.fields[f.key]) || '';
  return { id: conn.id, type: conn.type, label: conn.label || (c ? c.label : conn.type), fields };
}
function catalog() { return CONNECTORS.map(c => ({ id: c.id, label: c.label, group: c.group, help: c.help, fields: c.fields.map(f => ({ ...f })) })); }

function validate(type, fields) {
  const c = byId(type);
  if (!c) return ['unknown connection type'];
  const errs = [];
  for (const f of c.fields) if (!f.optional && !String(fields[f.key] || '').trim()) errs.push(`${f.label} is missing`);
  return errs;
}

async function run(conn, ctx) {
  const c = byId(conn.type);
  if (!c) throw new Error('unknown connection type');
  const r = await c.run(conn.fields || {}, ctx);
  return { metrics: (r.metrics || []).slice(0, 8), lines: (r.lines || []).slice(0, 6) };
}

// The default context: gh and a shell, with this computer's PATH.
function defaultCtx(extra = {}) {
  const BIN = require('./bin');
  const env = BIN.withPath(process.env, BIN.extraDirs(require('os').homedir()));
  const exec = (cmd, args, opts = {}) => new Promise((res, rej) => {
    const c = BIN.command(cmd, args, env);
    execFile(c.file, c.args, { ...c.options, env, timeout: 30000, maxBuffer: 4e6, ...opts }, (err, out, errOut) => (err ? rej(new Error(String(errOut || err.message).trim().split('\n').pop().slice(0, 200))) : res(String(out))));
  });
  return {
    gh: args => exec('gh', args),
    shell: (command, cwd) => (process.platform === 'win32'
      ? exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { cwd })
      : exec(process.env.SHELL || '/bin/sh', ['-lc', command], { cwd })),
    ...extra,
  };
}

module.exports = { CONNECTORS, catalog, publicView, validate, run, defaultCtx, _test: { appleToken, googleToken, getPath, ASC_STATE } };
