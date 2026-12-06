'use strict';
// conductor-project: read and update the dashboard's card for the project in the current folder
// (lib/projects.js). Meant for Claude Code and Codex: when a project starts, changes stage or
// ships, they say so here and the Projects page (and the paired computers) show it.
const path = require('path');
const { createPortfolio, keyOf, detect, KINDS, STAGES } = require('./projects');

const HELP = `conductor-project: the dashboard card of the project in this folder

  conductor-project                     show the card
  conductor-project set key=value …     change it; keys:
      name=…            display name
      kind=…            ${KINDS.join(' | ')}
      stage=…           ${STAGES.join(' | ')}   (dev = in development, review = in store review)
      platforms=a,b     e.g. ios,android,web,steam,windows
      description=…     one line about what it is
      note=…            what is going on now (shown until the next automatic summary)
      link="Label|URL"  add a link (repeatable), link-="Label" removes one
      part-of=…         this folder is a part (backend, web, …) of another project: its folder,
                        key or card name; part-of= (empty) makes it a project of its own
  conductor-project list                every project with a card
  --dir D                               a project folder other than the current one

Connections to stores and services (App Store, Google Play, Firebase, Adapty, …) hold keys, so
they are added by the user on the dashboard's Projects page, not here.`;

// A project given by folder, key (git:… / dir:…) or card name.
function resolveProject(v, m) {
  if (/^(git|dir):/.test(v)) return v;
  const fs = require('fs');
  const d = path.resolve(v);
  try { if (fs.statSync(d).isDirectory()) return keyOf(d); } catch {}
  const hit = Object.keys(m).filter(k => (m[k].name || '').toLowerCase() === v.toLowerCase());
  if (hit.length === 1) return hit[0];
  throw new Error(`no project "${v}": give its folder, its key (git:… or dir:…) or the name on its card`);
}

function main(argv) {
  let dir = process.cwd();
  const args = [];
  for (let i = 0; i < argv.length; i++) { if (argv[i] === '--dir') dir = path.resolve(argv[++i] || '.'); else args.push(argv[i]); }
  const cmd = args.shift() || 'show';
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') return console.log(HELP);
  const pf = createPortfolio({ configDir: process.env.CONDUCTOR_CONFIG_DIR, stateDir: process.env.CONDUCTOR_HOME });
  const fs = require('fs');
  const meta = () => { try { return JSON.parse(fs.readFileSync(pf.files.meta, 'utf8')).projects || {}; } catch { return {}; } };
  if (cmd === 'list') {
    const m = meta();
    const keys = Object.keys(m);
    if (!keys.length) return console.log('no project cards yet');
    for (const k of keys) console.log(`${(m[k].name || k).padEnd(28)} ${(m[k].stage || '-').padEnd(8)} ${(m[k].kind || '-').padEnd(8)} ${k}`);
    return;
  }
  const key = keyOf(dir);
  if (cmd === 'show') {
    const m = meta()[key] || {}, guess = detect(dir), d = pf.loadData();
    const s = (d.summaries || {})[key];
    console.log(`project   ${key}`);
    console.log(`name      ${m.name || path.basename(dir)}`);
    console.log(`kind      ${m.kind || (guess.kind ? `${guess.kind} (guessed)` : '-')}`);
    console.log(`stage     ${m.stage || '- (not set)'}`);
    console.log(`platforms ${(m.platforms && m.platforms.length ? m.platforms : guess.platforms).join(', ') || '-'}`);
    if (m.description) console.log(`about     ${m.description}`);
    if (m.partOf) console.log(`part of   ${(meta()[m.partOf] || {}).name || m.partOf}`);
    if (m.note) console.log(`note      ${m.note.text}`);
    if (s) console.log(`summary   ${s.text}`);
    for (const l of m.links || []) console.log(`link      ${l.label}: ${l.url}`);
    const r = (d.results || {})[key] || {};
    for (const x of Object.values(r)) console.log(`${x.type.padEnd(9)} ${x.ok ? [...(x.metrics || []).map(m2 => `${m2.label} ${m2.value}`), ...(x.lines || []).map(l => `${l.label}: ${l.text}`)].join(' · ') : 'error: ' + x.error}`);
    return;
  }
  if (cmd === 'set') {
    const cur = meta()[key] || {};
    const patch = {}; let links = (cur.links || []).slice();
    for (const a of args) {
      const m = a.match(/^([a-z-]+)=(.*)$/s);
      if (!m) throw new Error(`expected key=value, got "${a}"`);
      const [, k, v] = m;
      if (k === 'link') { const [label, ...u] = v.split('|'); links = links.filter(l => l.label !== label.trim()).concat({ label: label.trim(), url: u.join('|').trim() }); patch.links = links; }
      else if (k === 'link-') { links = links.filter(l => l.label !== v.trim()); patch.links = links; }
      else if (k === 'note' || k === 'summary') patch.summary = v;
      else if (k === 'part-of') patch.partOf = v.trim() ? resolveProject(v.trim(), meta()) : '';
      else if (['name', 'kind', 'stage', 'platforms', 'description'].includes(k)) patch[k] = v;
      else throw new Error(`unknown key "${k}" (see --help)`);
    }
    if (!Object.keys(patch).length) throw new Error('nothing to set (see --help)');
    if (!cur.name && !patch.name) patch.name = path.basename(dir);
    patch.by = `${process.env.CODEX_HOME || /codex/i.test(process.env.CONDUCTOR_HOST || '') ? 'Codex' : 'Claude'}`;
    pf.setMeta(key, patch);
    console.log(`updated ${key}`);
    return main(['show', '--dir', dir]);
  }
  throw new Error(`unknown command "${cmd}" (see --help)`);
}

try { main(process.argv.slice(2)); } catch (e) { console.error(`conductor-project: ${e.message}`); process.exitCode = 2; }
