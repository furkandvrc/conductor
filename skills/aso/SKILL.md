---
name: aso
description: App Store Optimization for mobile apps and games on the Apple App Store and Google Play, in every language the app supports, live or not yet launched. Audits metadata, keywords, screenshots, video, ratings, vitals and localization; researches keywords per country without a paid tool; estimates uplift ranges from real data; plans Google Ads App campaigns; writes creative briefs; and applies approved metadata changes with a dry-run diff first. Requires the `aso` CLI. Trigger on "ASO", "store listing", "mağaza sayfası", "anahtar kelime", "keywords", "screenshots", "app preview", "conversion", "impressions", "gösterim", "indirme artışı", "Google Ads app campaign", "store optimization", "mağaza optimizasyonu".
---

# ASO: audit, research, plan, apply

```bash
aso apps                                   # registered apps (apps.yaml)
aso snapshot <app> [--no-perf]             # pull everything → data/<app>/<time>.json (+ latest.json)
aso audit <app> [--json]                   # rule findings, severity, metric, lever
aso report <app> --out reports/<app>.md    # status, baseline, findings, uplift ranges, ads plan
aso keywords <app> --locale en-US --country us [--store ios|play] [--deep]
aso plan-keywords <app> --locale en-US --country us  # A/B/C/X plan: difficulty, brand gate, golden terms → data/<app>/plans/
aso ranks <app> --country us [--terms "a,b"]        # record ranks (top 200) → data/<app>/ranks.jsonl
aso rank <app> --country us --keywords "a,b,c"      # one-off rank via asc, no history
aso mark <app> "text" [--kind release|change|note]  # dated marker for impact reports
aso impact <app> --since YYYY-MM-DD                 # value-weighted rank change before/after
aso pack <app> --locale en-US --words "a,b,c" [--name … --subtitle …]   # 100-char keyword field
aso ads <app> [--budget N]                 # Google Ads App campaign plan from real spend/CPI/value
aso brief <app> --out reports/<app>-brief.md        # screenshots / video / events to make
aso apply <app> proposals/<file>.yaml      # validate + diff + store dry-run; add --yes only after the user approves
aso track <app>                            # applied changes and snapshot history
```

`aso` reads `apps.yaml` (or `--config` / `ASO_CONFIG`): one entry per app with its App Store id,
Play package, project path (for in-game languages), GA4 property, Ads campaign prefix and seed
keywords per language, plus where credentials live. Credentials are never in that file; the CLI
uses the `asc` keychain profile, a Play service-account JSON, a GA4 token and Google Ads ADC.

## Workflow

1. **Snapshot first, every time.** `aso snapshot <app>`. Read the stderr lines: a source that could
   not be read is recorded as `unavailable` with a fix, never as zero. Say which sources were
   missing before drawing conclusions. App Store Analytics (impressions, page views, first
   downloads, conversion by source and territory) is read when `credentials.asc_analytics_profile`
   names an Admin-role asc profile with an active report request; Apple produces the first data
   1–2 days after the request, and until then it is recorded as unavailable, never as zero.
2. **Audit and report.** `aso report <app>`. Lead with: live status per store, the weekly organic
   baseline, the top 3 levers by mid estimate, and anything critical (policy, vitals).
3. **Keywords, per language and per country.** For each store locale:
   - `aso keywords <app> --locale L --country C` (Apple) and `--store play`. Popularity is an
     autocomplete-position *proxy*, not search volume; say so. Unmeasured difficulty is neutral.
   - `aso plan-keywords <app> --locale L --country C` (Apple) turns the research into tiers:
     A = already top 10 or difficulty ≤35, B = difficulty ≤55, C = high value but hard, X = brand
     or off-topic. Difficulty (1–100) is a calibrated 6-part score from the top-10 results;
     golden = popularity ≥30, difficulty ≤45, not a brand, relevance ≥0.5.
   - Drop anything flagged `app_title`, `brand_or_version`, `brand_risk` or `brand`: competitor
     names and trademarks are rejected by both stores.
   - Judge relevance yourself; the tool's relevance is word overlap only.
   - `aso ranks <app> --country C --terms "…"` before any change records the baseline; a failed
     or rate-limited check is stored as `failed`, never as "not ranking". After a change,
     `aso mark` it and later read `aso impact --since <date>`.
   - Apple: put the top terms in name/subtitle; `aso pack` fills the keyword field (single words,
     no repeats of name/subtitle words, no "game/app/free", ≤100 characters). Use the extra
     localizations each storefront indexes (US: es-MX, pt-BR, fr…; en-GB in TR/DE/FR/ES/MX/BR; en-US
     in JP; Türkiye's *default* is en-GB) and never duplicate a word across localizations that share
     a storefront.
   - Play: title + short description carry the main terms; the full description is indexed, so
     write 2,500–4,000 characters of readable copy that mentions each core term naturally 3–5 times.
4. **Write a proposal** in `proposals/<app>-<topic>.yaml` (format in `aso apply --help` / the module
   docstring). Copy follows the studio voice in `apps.yaml` → `studio.copy_voice`. Translate into
   every store language the game supports; have a second model check non-English copy
   (`delegate`), and keep the Turkish/Japanese/etc. text native, not literal.
5. **Dry-run.** `aso apply <app> proposals/<file>.yaml` shows the diff, validates limits and policy
   words, runs `asc metadata push --dry-run` and a Play edit validation that is discarded. App Store
   name/subtitle/keywords need an editable version; promotional text does not. With `--yes`, the
   tool first re-reads the live values and refuses if a field it would change was edited since the
   snapshot (re-snapshot, or `--force`), and afterwards reads them back (`applied` / `partial`).
6. **Apply only with the user's explicit approval** of that diff: `--yes`. It logs to
   `data/<app>/changes.jsonl`. Never apply on your own initiative, never change prices, IAPs,
   availability or age rating here.
7. **Creative.** `aso brief <app>` lists the missing screenshots, video and events per locale and
   gives the storyboard and specs. Produce stills with the `image` skill, framed screenshots with
   `asc screenshots frame`, video with hyperframes; test big changes with App Store Product Page
   Optimization or a Play store listing experiment (≤2 variants), one variable at a time.
8. **Paid.** `aso ads <app>` uses real spend, CPI by country and GA4 revenue by country. Present it
   as a plan; budget changes and campaign edits are the user's call.
9. **Measure.** Re-snapshot weekly; compare with `aso track`. Replace the uplift priors with the
   studio's own before/after results as they accumulate.

## Estimates: how to present them

- Always as ranges (low / mid / high), per store, with the factor they move (impressions or
  conversion). Never sum levers; the report already combines them with diminishing returns.
- Convert to installs only against a measured baseline (GA4 organic installs per week); with no
  baseline (pre-launch) give relative ranges only.
- Name the evidence quality: most public uplift figures are vendor case studies or older than 2024.

## Facts worth remembering

- Apple keyword field: 100 **characters** in practice (a live 86-char / 224-byte Japanese field was
  accepted), comma-separated, no spaces. Description and promotional text are not indexed.
- Screenshot-caption indexing on the App Store is disputed; write captions for conversion only.
- Play vitals: user-perceived crash rate > 1.09% or ANR > 0.47% (28 days) reduces visibility.
- Play experiments and custom store listings are not in the Play API; do them in Play Console.
- Google Ads App campaigns: daily budget ≥ 50× target CPI (installs) or ≥ 10× target CPA (actions);
  don't change anything during the ~7–14-day learning period.
