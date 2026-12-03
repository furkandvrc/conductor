// Model names, the same in the dashboard, the usage report and the office: the model is the thing
// that does the work (Opus 5.5, GPT-6 Luna); the CLI that ran it (Claude Code, Codex,
// Antigravity) is secondary. Loaded by Node (require) and by the dashboard page (<script>).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ModelNames = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const EFFORT = /-(?:minimal|low|medium|high|xhigh|max|thinking)$/;
  const cap = w => (w ? w[0].toUpperCase() + w.slice(1) : w);
  // Claude Code's model aliases (`--model sonnet`) resolve to the newest model of the family;
  // keep this in step with the claude-api model list when a family gets a new version.
  const ALIAS = { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5', fable: 'claude-fable-5-2' };
  // What a worker runs when no model is set (its CLI's own default).
  const WORKER_DEFAULT = { codex: 'Codex default', gemini: 'Antigravity default', cursor: 'Cursor auto', copilot: 'Copilot auto', opencode: 'OpenCode default', qwen: 'Qwen default', local: 'Local model', claude: 'Claude default' };

  // → { id: canonical id (variants such as effort levels and date stamps merged), label }
  function canon(model, worker) {
    let m = String(model == null ? '' : model).trim();
    if (!m || m === '(default)' || m === 'default') return { id: `default:${worker || ''}`, label: WORKER_DEFAULT[worker] || 'Default model' };
    m = m.replace(/\[.*\]$/, '').replace(/@long$/, '').replace(/-\d{8}$/, '');
    const lower = m.toLowerCase();
    let x = (ALIAS[lower] || lower).match(/^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/);
    if (x) return { id: `claude-${x[1]}-${x[2]}${x[3] ? '-' + x[3] : ''}`, label: `${cap(x[1])} ${x[2]}${x[3] ? '.' + x[3] : ''}` };
    if (lower === 'auto') return { id: `auto:${worker || ''}`, label: worker === 'cursor' ? 'Cursor auto' : worker === 'copilot' ? 'Copilot auto' : 'Auto' };
    if (lower === 'image' && worker === 'gemini') return { id: 'gemini-image', label: 'Gemini image' };
    const base = lower.replace(EFFORT, '');
    x = base.match(/^gpt-([\d.]+)(?:-(.+))?$/);
    if (x) return { id: base, label: `GPT-${x[1]}${x[2] ? ' ' + x[2].split('-').map(cap).join(' ') : ''}` };
    x = base.match(/^gpt-oss[:-](\d+b)$/);
    if (x) return { id: base, label: `gpt-oss ${x[1].toUpperCase()}` };
    x = base.match(/^gemini-([\d.]+)-(.+)$/);
    if (x) return { id: base, label: `Gemini ${x[1]} ${x[2].split('-').map(cap).join(' ')}` };
    x = base.match(/^([a-z]+)-([\d.]+)$/);
    if (x) return { id: base, label: `${cap(x[1])} ${x[2]}` };
    return { id: m, label: m };
  }
  const label = (model, worker) => canon(model, worker).label;
  return { canon, label };
});
