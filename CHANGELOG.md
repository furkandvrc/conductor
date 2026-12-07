# Changelog

## 0.20.1

### Fixed

- **ASO page.** The daily run line no longer shows the word "null" next to the time and the Run now
  button.

## 0.20.0

### Added

- **ASO dashboard.** Shows App Store Optimization snapshots, store traffic, keyword ranks,
  timeline, findings and warnings, with a compact ASO summary on matching project pages. Configure
  the status JSON path in Settings → ASO status file; defaults to
  `~/Documents/projects/aso-analytics/data/status.json`. The dashboard also runs the daily ASO job
  locally on a schedule and provides a Run now action.

## 0.19.2

### Fixed

- **App Store downloads and proceeds were always 0.** Sales reports were requested as JSON, which
  Apple refuses (406) for these gzipped reports, and the refusal was shown as zero sales. They
  are now requested as gzip, and any other failure is shown instead of a zero.

## 0.19.1

### Fixed

- **App Store sales.** A key without the Sales role used to show 0 downloads and $0 proceeds; the
  connection now says the key cannot read sales reports and which roles can.

## 0.19.0

### Added

- **ASO skill.** `aso` audits store listings on the App Store and Google Play, researches
  keywords per country, plans Google Ads App campaigns and applies approved metadata changes after
  a dry-run diff. It works through a separate `aso` command-line tool.

## 0.18.1

### Added

- **Google Analytics with your own Google sign-in.** The Firebase / Google Analytics connection
  also takes a signed-in user's key (`gcloud auth application-default login`, or any OAuth token
  file with a refresh token), so a property works without giving a service account access to it.

## 0.18.0

### Added

- **A page for each project.** A card opens the project's page: what is going on (summary and
  latest sessions), every number by service, its connections, the computers and paths with git
  state, and its details to edit.
- **Connect a service** is a page of tiles with each service's logo and what it shows; one opens a
  form with where to find each key, and **Save and test** shows what came back.
- **Parts.** Several repositories of one product (app, backend, website…) fold into one project:
  one card and one page, each part keeping its own connections. `conductor-project set
  part-of=<folder, key or name>` does it from Claude Code or Codex.
- **More projects found:** folders Codex worked in, and git repositories and projects in the usual
  code folders (`CONDUCTOR_PROJECT_DIRS` for more), not only folders Claude Code worked in.
- **Paired computers send their project lists** with their cards, so a project that is only on one
  computer shows on both, once.

### Fixed

- A device call (`device_run`, `device_job`…) no longer breaks when the dashboard restarts to a
  newer version: the dashboard waits for remote calls and jobs to end before handing over, and
  reading calls are retried until it is back.

## 0.17.1

- Projects: folders that are not projects stay off the page: home folders, temp and
  scratch folders, Windows system folders, and a plain folder that only holds other
  projects. A card you made for one of them still shows.

## 0.17.0

### Added

- **Projects page.** Every project on your computers, one card each, a project on two computers
  being one card.
  - **What it is and where it stands:** type, platforms, and a stage: idea, in development,
    testing, in review, live or paused. Type and platforms are guessed from the folder.
  - **What is going on now:** a two or three sentence summary of the latest sessions, written by
    Claude Haiku in the language you work in (`CONDUCTOR_PROJECT_SUMMARY=off` to stop it), or a
    note from you, Claude or Codex.
  - **Where it lives:** computers, branch, uncommitted and unpushed changes, last activity.
  - **Numbers from its services:** GitHub (automatic), App Store Connect, Google Play, Firebase /
    Google Analytics, Adapty, RevenueCat, Stripe, Sentry, Vercel, Steam, itch.io, any JSON API
    and a command of your own. Keys stay on the computer they were entered on (mode 600) and never
    reach the browser.
  - **Shared between paired computers:** the cards and the latest numbers, not the keys.
- **`conductor-project`:** Claude Code and Codex read and update the card of the project they work
  in (`conductor-project set stage=test note="…"`); the session-start message tells them when.

## 0.16.0

### Changed

- **A clearer dashboard.**
  - **Navigation:** a sidebar groups the pages by what you come to do: your work (Overview,
    Tasks, Workers), spending (Usage, Accounts) and your computers (Devices, Office).
    Language, theme and the running-task indicator sit at its foot. On narrow screens it
    becomes a top bar.
  - **Overview:** opens with one tile per area: delegated work, workers ready (and which
    enabled ones were not found), the Claude account in use with its limits, and the other
    computers. Each tile links to its page and is marked green, amber or red when it needs
    you. The timeline of delegated work follows straight after.
  - **Readability:** larger type (15 px base), stronger contrast for secondary text, a
    graphite and teal palette in both themes.
  - **Workers:** the model pool is folded away unless the worker has one.

## 0.15.1

### Added

- **Update Conductor from the dashboard.** Settings → System → **Update Conductor** runs Claude Code's
  plugin update (and Codex's, when it has the plugin), then restarts the dashboard on the new
  version. No terminal commands needed.
- **Re-check workers.** The Workers page has a **Re-check** button that looks for worker CLIs again,
  for example right after installing one.

### Fixed

- **A worker installed while the dashboard was running did not show up** until the dashboard
  restarted. On Windows the PATH was read only once, at start. It is now read again on every
  check: a new CLI appears within a minute, or at once with Re-check.
- **Sync now could miss a change made a moment before.** When a pull was already running it returned
  that pull, which might have read the other computer's file list before the change. It now runs
  one more pull after it.

## 0.15.0

### Added

- **Work on the other computer.** Paired computers can hand each other work, both ways. Claude gets
  `device_*` tools (a new `devices` MCP server):
  - `devices`, `device_info`: list paired computers; system and Conductor details of one (OS,
    versions, workers and where they were found, projects, PATH);
  - `device_ls`, `device_read`, `device_write`: folders and files;
  - `device_run`: shell commands (PowerShell on Windows);
  - `device_claude`: give Claude Code a task there;
  - `device_job`, `device_stop`: follow and stop long work.
- **Permission is set on the computer the work happens on.** Devices → *What paired computers may
  do here*: off (default), read or full (`CONDUCTOR_REMOTE`).
  - Credential stores are never readable or writable, symlinks included.
  - Every call is logged to `sync/remote.log` and shown on the Devices page.
  - Commands, writes and tasks also raise a notification.
- **Peer cards show what the other computer allows.**

### Fixed

- **Windows: the dashboard stayed on an old version.** A new session now starts the dashboard with
  a Node starter (`lib/panel.js`) instead of a Git Bash background job. The starter replaces an
  older dashboard: it asks it to quit, and stops it by process id if it is too old to know how.
- **Sync now** waits for a pull that is already running instead of returning at once.

## 0.14.2

### Fixed

- **Windows: workers installed with PowerShell.** Worker CLIs that a PowerShell script installed are
  now found and started.
  - **`.ps1` launchers:** npm's PowerShell shim is read and the CLI behind it is started directly;
    any other `.ps1` runs through `powershell -File`, which receives the arguments as they are.
  - **Current PATH:** the PATH is also read from the registry, so a CLI installed after the
    dashboard started is found without a restart.
  - **Install folders:** scoop, pnpm, bun and the folders of the OpenCode and Cursor install
    scripts are searched too.
- **Windows: the dashboard stayed on the old version after an update.**
  - **Restart order:** the restart now asks the old dashboard to quit before trying a signal (under
    Git Bash the Windows process id is not one bash can signal).
  - **Self-update:** the dashboard also notices a newer install next to its own and hands over to
    it within a minute.

## 0.14.1

### Fixed

- **Workers on Windows.** Installed workers did not show up on Windows and could not be started.
  - **Finding them:** CLIs are now looked up with their Windows extensions (`copilot.cmd`,
    `agy.exe`…). The search also covers the usual install folders (npm's global folder, WinGet
    links).
  - **Starting them:** npm's `.cmd` shims are read and the CLI behind them is started directly (its
    `.js` with Node, or its `.exe`). The task text therefore reaches the worker untouched, never
    through `cmd.exe`. Only a `.cmd` that is not an npm shim goes through `cmd.exe`, with every
    argument escaped.
  - **Where it applies:** the same lookup is used by `delegate`, the session-start worker list and
    the dashboard.

## 0.14.0

### Added

- **Continue on another computer.** A new **Devices** page syncs Claude Code sessions between your
  computers on the same network (Mac, Windows, Linux). Start a session on one computer and pick it
  up on the other with `claude --resume`, or from the command the page shows.
  - **Pairing:** computers find each other by UDP broadcast and pair once. Both screens show the
    same six-digit code (X25519 with commit-then-reveal, so a device in the middle cannot make
    the codes match). Pairing by IP address works too.
  - **What moves:** for projects on both computers, session transcripts with their subagents and
    saved tool outputs, plus the project's memory, from the last 14 days.
  - **Project matching:** projects match by git remote (or folder name). Clones in the usual
    places are found by themselves; any other folder can be linked on the page.
  - **Paths:** paths are rewritten to the local project folder and home directory.
  - **Merging:** transcripts are merged line by line (by uuid, and by position for metadata lines)
    and never overwritten. A session continued on both computers keeps both branches. For memory,
    the newer copy wins.
  - **Encryption:** every request and reply is AES-256-GCM, bound to its sender, direction and
    request, with replay protection. Only paired computers get an answer.
  - **Git check:** the page compares git state on both sides and warns when the code differs from
    the conversation.
  - **Off by default:** sync is off until you turn it on. Settings: `CONDUCTOR_SYNC`,
    `CONDUCTOR_SYNC_NAME`, `CONDUCTOR_SYNC_PORT` (4749), `CONDUCTOR_SYNC_DAYS` (14).

## 0.13.0

### Changed

- **Models first, tools second.** Claude Code, Codex and Antigravity are tools; what does the work
  is the model. The dashboard and the office now name the model (Opus 5.5, Sonnet 5.5, GPT-6 Luna,
  Gemini image) and show the tool that ran it in small type ("Sonnet 5.5 · Antigravity").
  - Usage: one row and one chip per model, with the tools that ran it; the same model run by two
    tools (Sonnet 5.5 through Antigravity and through Claude Code) is one row. Click a model to see
    it alone, split by tool. Effort variants and date stamps are merged (`claude-sonnet-5-5-medium`
    is Sonnet 5.5), and Claude Code's aliases (`sonnet`) count as the model they stand for.
  - Overview: daily cost by model; the delegated-work timeline has one lane per model.
  - Tasks and Workers: a model column (with the tool) and a model filter.
  - Office: worker characters are named after the model they run, and Claude Code sessions after
    the Claude model in use (the most used in the last day), instead of "Claude".
  - A model keeps its colour on every page (`lib/modelnames.js` names them everywhere; colours
    follow the last 30 days' use).


## 0.12.0

### Added

- **Usage of every model on one page.** The dashboard's "Claude usage" page is now **Usage**: Claude
  Code (its transcripts), Codex (its session files, and the token total each delegated `codex
  exec` run prints) and every delegated task by worker and model, with source and project
  filters, cost/token/task charts and model, project and session tables. Workers whose CLI prints
  no token counts (Antigravity, Cursor, Copilot) are counted by tasks and time, and models without
  a price are flagged instead of shown as $0.
- **Accounts page.** Each Claude account's 5-hour and weekly use with reset times, switch and
  "make main" buttons, the switch history, what the account bridge shares (connectors per account,
  connected browsers, skipped connectors) with a "check again" button, and the switching and
  sharing settings, which moved here from Settings. Usage older than 10 minutes is re-read when the
  page or Overview loads (reading usage spends no tokens).
- **The browser follows the session after an account switch.** The account bridge now offers every
  account's Chrome (the active one's too) under stable `<account>_chrome__<tool>` names, and a new
  `PreToolUse` hook (`lib/chromeguard.js`) points a session that started its browser work on one
  account back to that browser when Claude Code has switched to another, instead of letting the
  built-in tools land in a different Chrome without the session's tabs and sign-ins.

### Fixed

- **Usage stopped updating when one transcript could not be read.** A single file Claude Code's
  user could not open (EACCES) ended every index scan, so the dashboard showed no Claude data for
  weeks. Unreadable files are now skipped and counted.
- **Bridged tools no longer vanish on a network hiccup or a slow browser pairing.** A failed
  connector listing keeps the tools found before; a browser that answers "no browsers" right after
  the bridge starts is asked again, and a browserless result is re-checked after 3 minutes instead
  of 30.


## 0.11.0

### Added

- **Account bridge: connectors and Chrome of every saved Claude account, in every session.**
  claude.ai connectors are added per account and the Claude in Chrome extension pairs with the
  account it is signed in to, so a session on one account could not reach the Figma, Notion or
  Atlassian connector added on the other, or the browser signed in to it, and an account switch
  took them away mid-task. The plugin now ships an MCP server (`accounts`, `lib/connectors.js`)
  that offers, for every saved account other than the active one, the connectors the active
  account lacks (`<account>_<connector>__<tool>`, called through Anthropic's MCP proxy with that
  account's sign-in) and its Chrome browser (`<account>_chrome__<tool>`, Claude Code's own
  `--claude-in-chrome-mcp` run with that account's sign-in, started on the first browser call).
  No model request is involved, so an account at its usage limit still serves them. When the
  active account changes, the tool list follows (`tools/list_changed`). On by default once two
  accounts are saved; `CONDUCTOR_ACCOUNT_CONNECTORS=0` / `CONDUCTOR_ACCOUNT_CHROME=0` and two
  dashboard switches turn it off. `claude-account connectors` shows what is bridged and why
  anything was skipped (a connector not signed in on claude.ai, a sign-in without connector
  access).

## 0.10.0

### Fixed

- **gen-image reports a quota error at once instead of timing out.** Antigravity's image subagent
  writes a 429 / RESOURCE_EXHAUSTED error only to its conversation transcript; gen-image waited
  for an image file that could not appear and gave up after 300–600 s with "no image appeared".
  It now runs `agy` in the background and reads the transcripts while it waits
  (`scripts/agy_status.py`): a quota or usage limit exits with code 6 and the reset time, a
  missing sign-in with 7, and an agent that ended its turn with no image (a refused prompt) with
  8 and the agent's own words, within seconds. Images made before a limit hit are kept. `agy`
  no longer outlives the script.
- **Every worker stops early on a quota, usage-limit or sign-in error.** `delegate` watches each
  CLI's output for its own error lines (agy's `AGY_ERROR … RESOURCE_EXHAUSTED`, Codex's and
  Claude Code's "You've hit your … limit", Gemini CLI's "Quota exceeded", "not logged in", an
  invalid key), gives the CLI 10 seconds to exit, then stops it: a Gemini worker that sat on a
  429 until its 600 s timeout now fails in about 10 s. Only lines that start like an error count,
  so a worker reading or quoting code about rate limits is not stopped. Endpoints map HTTP
  429/402 and 401/403 the same way.
- **The failure says why.** Exit code 6 (limit) or 7 (sign-in), a one-line reason and what to do
  next are printed above the stderr tail and stored as `reason` in the run log. `delegate list`,
  and so the session-start worker list, warns that a worker hit its limit or is not signed in
  instead of a bare "last run failed (exit 1)". The dashboard shows "Usage limit" / "Not signed
  in" instead of "Failed (1)".

## 0.9.0

### Added

- **Stopped work carries on after an account switch.** When a Claude Code turn stops on a usage
  limit and conductor switches to an account with room, the StopFailure hook (now `asyncRewake`)
  waits out Claude Code's 30-second credential cache and wakes that session with an instruction
  to continue from where it left off. Each session is woken at most once per 10 minutes: if it
  stops on a limit again (it was still on the old account), it is told to `/exit` and
  `claude --continue` instead, so there is no loop. Other sessions stopped by the same limit are
  woken too. `CONDUCTOR_ACCOUNT_RESUME=0` turns it off.
- **`delegate claude` retries after a switch.** A Claude worker that fails with a usage-limit
  message triggers the rotation; if the account in use then has room, the task runs once more,
  with a note to check what the first run already changed.

### Fixed

- A limit error from a session still on the previous account no longer marks the account that
  was just switched to as limited (within 10 minutes of the switch, when its fresh usage shows
  room).

## 0.8.0

### Added

- **Early limit resets are noticed, without spending tokens.** Account usage is read from Claude's
  usage endpoint, which costs nothing. Until now an idle account's usage stopped updating once its
  sign-in token expired (about 8 hours), so a 5-hour or weekly window that reset early was only
  noticed at the announced reset time. Conductor now refreshes an idle account's token itself
  (never the one Claude Code is using) and keeps its usage current, so it goes back to the main
  account within a few minutes of an early reset. A per-account lock keeps a refresh and a switch
  to that account from overlapping across hooks, the dashboard and the CLI.
  `CONDUCTOR_ACCOUNT_REFRESH=0` turns this off.
- **The check also runs in the background.** The dashboard server runs the rotation check every
  `CONDUCTOR_ACCOUNT_POLL` seconds (default 300), sharing the prompt hook's throttle, so a reset is
  picked up even when no prompt is sent; a switch shows a desktop notification.

## 0.7.0

### Added

- **Claude account rotation goes back to the main account.** When conductor has moved to a spare
  account and the main one has room again (its 5-hour or weekly window reset), it switches back
  at the next check instead of staying on the spare until that one runs out too. The main account
  is the first one saved; change it with `claude-account primary <name>` or the dashboard's
  "Make main" button. When the main account is free it is also the first choice whenever the
  active one hits its limit. An account picked by hand (`claude-account use`, the dashboard) is
  kept until it reaches its own limit. `CONDUCTOR_ACCOUNT_RETURN=0` (dashboard: "Go back to the
  main account") keeps the old behaviour.

## 0.6.1

### Fixed

- **Worker model lists counted banner and error lines as models.** `agy models` prints
  "Fetching available models..." first, which showed up as a model, so an Antigravity CLI that
  was not signed in (or could not reach its service) reported "1 model". Model ids are now
  matched strictly for Antigravity and Cursor, Codex's JSON is parsed from stdout only and
  survives warning lines, and an empty list is reported as an error with the CLI's own output
  (dashboard and `delegate models`) instead of a silent count.
- OpenCode now lists its models (`opencode models`) in the dashboard.

## 0.6.0

### Added

- **Claude account rotation.** Keep several Claude subscriptions signed in; when the active one
  reaches its 5-hour or weekly limit, Conductor moves Claude Code to the next account that still
  has room. `claude-account add <name>` saves the current sign-in, `claude-account login <name>`
  signs another account in without touching the current one, `claude-account list|status|use|
  remove` manage them. A background `UserPromptSubmit` hook checks usage (at most every 5
  minutes) and a `StopFailure` hook reacts to a rate-limit error at once; a desktop notification
  says when it switched. Only the `claudeAiOauth` field of Claude Code's credential store and
  `oauthAccount` in `~/.claude.json` change; MCP sign-ins and every other setting stay as they
  are. New sessions and `delegate` runs use the new account immediately; a running session picks
  it up at its next token refresh, or with `/exit` + `claude --continue`.
- Dashboard → Settings: a Claude accounts card with usage per account and a switch button.
- Settings `CONDUCTOR_ACCOUNTS` (0 turns rotation off), `CONDUCTOR_ACCOUNT_THRESHOLD` (usage %
  that counts as limited, default 98), `CONDUCTOR_ACCOUNT_POLL` (seconds between checks, 300).

## 0.5.0

### Added

- **Running tasks are visible.** `delegate` keeps a marker in `running/` while a worker runs, so the
  dashboard shows it the moment it starts, with a live timer: in the top bar, on Overview and on
  Tasks. A marker whose process has died is removed by the dashboard.
- **Worker activity timeline on Overview:** one row per worker, one mark per task, over 24 hours,
  7 or 30 days. Click a mark for the task, report and log.

### Changed

- **New dashboard design:** a top bar instead of the sidebar, a plain sentence saying what is
  happening now, light and dark themes built on one palette.
- **Tasks opens on the last 7 days** (24 hours, 30 days and All are one click away), and Recent
  tasks on Overview covers 7 days. Records from before task text was kept only show under All.
  Nothing is deleted.
- Overview and Tasks refresh when a task starts or ends, and an open tab reloads itself when the
  dashboard is updated.

### Fixed

- A dashboard left running by an older install kept serving its old pages after a plugin update;
  `conductor-panel start` (run at session start) now replaces an older one.
- The Workers and Tasks pages re-rendered every minute, discarding unsaved edits and search focus.
- Switching pages quickly could paint the slower page over the one you had opened.
- A worker's colour changed when another worker was switched off.
- Durations could read "1 min 60 s".
- `/api/runs` would fail on a very large `runs.jsonl`; it is also no longer re-parsed on every request.

## 0.4.0

### Added

- **Delegation level** (dashboard → Settings, `CONDUCTOR_DELEGATION`: off, light, balanced, max).
  The session-start note now gives the orchestrator a concrete list of what to delegate at that
  level instead of a cost judgement it made case by case (and almost always answered "inline":
  no `delegate` run in the week after 0.3.1).
- **Mid-session reminder.** A `PostToolUse` hook counts inline file reads (Read/Grep/Glob and
  `cat`/`grep`/`sed -n`/… through Bash) since the last `delegate` call and, every 20/8/4 of them
  (light/balanced/max), adds one line to the context naming the workers. Silent otherwise.
- **Model pools.** Each worker can list models with an on/off switch and a weight (dashboard →
  Workers). Without `--model`, `delegate` picks the model furthest below its share over the last
  14 days, so a 60/30/10 split holds even over a few runs. `delegate list` shows the shares.

### Changed

- **Brief reports by default** (`CONDUCTOR_REPORT=brief`): workers end with
  `STATUS / ANSWER / CHANGED / UNSURE` in under 120 words, and the default report cap is 30 lines.
  `full` restores the 300-word report and 60 lines.
- The delegate skill has a brief template (goal, files, context, constraints, done-when): long
  brief, short report.

## 0.3.1

### Changed

- **The orchestrator now actually delegates.** Usage data showed the session-start note and the
  skill lost to the host's "handle it inline" default. The note and the `delegate` skill now say
  that using `delegate` counts as the user asking (it is not the Agent tool), and leave the
  decision to the orchestrator: delegate whenever checking the result costs less than doing the
  work. The "fewer than three file reads" rule is gone.
- **Worker reports lead with the answer.** The contract asks for the result first (findings with
  file:line references), then files changed and open questions, in up to 300 words.

### Fixed

- A worker's answer was lost when its output passed the line cap: only the `## REPORT` section was
  shown, and that section held no answer. A `## REPORT` longer than the cap now keeps its head
  instead of the output's tail.
- Codex host detection through `PLUGIN_ROOT`, Codex model listing, local-time run ids, a single
  copy of a migrated secret, and parallel version probes.
- Office: alert statuses stay on labels, workers sit in a "Workers" area, labels sit above speech
  bubbles, the Pixel Agents request body limit is 16 MB, and the patch no longer writes to a stray
  file.

## 0.3.0

### Added

- **Worker registry.** Codex, Claude Code, Gemini CLI, OpenCode and Qwen Code join Antigravity,
  Cursor and Copilot. Custom CLIs can be defined in `workers.json`; `{prompt}`, `{model}` and
  `{dir}` are substituted per argument.
- **Multiple OpenAI-compatible endpoints**, each with its own name, URL, secrets, model and role.
  The single `local.env` from 0.2 is migrated automatically.
- **Codex plugin** (`.codex-plugin/plugin.json`). Codex can orchestrate and delegate to Claude
  Code and the other workers. The session-start hook detects the host from the transcript path,
  excludes the host from its own worker list, and gives Codex the full path of `delegate`.
- **Orchestrator setting** (automatic, Claude Code or Codex), with one-click installation into
  each host from Settings.
- **Workers page as a management screen**: turn workers on or off; set model (loaded from the
  CLI or `/v1/models`) and role; add, edit, test and delete endpoints.
- `delegate list`, `delegate models <worker>`, and a "last run failed" warning (for example an
  expired login) in the list given to the orchestrator.

### Changed

- `delegate` is now Node (`lib/delegate.js`) behind the same command. Heartbeats run in-process,
  so no background shell loops remain.
- Nested delegation is refused: a worker cannot call `delegate`, which prevents loops.
- Office labels come from the registry.
- Office labels show "Needs approval" and "Waiting for input" under the name again; the 0.2.1
  label patch had hidden them.
- Speech bubbles (permission, turn done) are visible again. With "Always Show Labels" on, the
  name label covered them; it now moves above a character's bubble.
- Workers are mapped to an office area named `Workers` (`CONDUCTOR_OFFICE_AREA`), so they sit
  together and away from Claude sessions.
- Pixel Agents' 64 KB request limit is raised to 16 MB (localhost only). Its own Claude hook
  posts whole tool inputs, and large ones were rejected with HTTP 413, which lost events.
- The Claude Code worker runs with `--safe-mode`. It loads none of the user's hooks, plugins or
  `CLAUDE.md`, so its context stays lean, and it still uses the signed-in plan.
- The Codex worker lists its models from `codex debug models`.
- Host detection uses `PLUGIN_ROOT` (set only by Codex) and the plugin path. It works in
  ephemeral sessions too. Verified end to end: Codex delegated a task to Claude Code.


## 0.2.1

- The office hides background sessions that are not your work: claude-mem's observer sessions by
  default, configurable with `CONDUCTOR_OFFICE_HIDE`. Their token cost still shows in the
  dashboard.
- The Pixel Agents patch is now rebuilt from the pristine bundle every time, so changes never stack.

## 0.2.0

### Added

- **Dashboard** (http://127.0.0.1:4747) in English and Turkish, with pages for Overview,
  Claude usage, Workers, Tasks, Office and Settings.
- **Claude usage index.** Reads Claude Code transcripts incrementally, counts each message id
  once, applies list pricing including cache write tiers and fast mode, and names projects after
  their git repository (worktrees included).
- **Setup checklist** on the Overview page, and the `/conductor:setup` skill.
- **Local worker settings.** Models are loaded from the endpoint's `/v1/models`, any custom id
  is accepted, and a connection test distinguishes Cloudflare blocks from auth errors.
- **Budgets** and **editable prices**.
- **Persistent office characters.** Each worker sits idle at a desk and works while a task runs.
- **Unit tests** (`node --test tests/*.test.js`), `scripts/selftest.sh`, and CI.

### Changed

- The `local` worker is generic: any OpenAI-compatible endpoint, labelled "Local". If no model
  is set, `delegate` uses the first model the endpoint lists.
- Pixel Agents runs on port 4748 inside the dashboard. Conductor enables its "Watch All
  Sessions" setting itself.

### Fixed

- `delegate` hung when stdin was an inherited socket, such as Claude Code's Bash tool.
- `delegate` left the office showing a worker as busy after an early exit.
- Non-JSON replies from the local endpoint (for example a WAF block page) now produce a readable
  error.
- `gen-image` used BSD-only `stat`. It now works on Linux, and converts images with `sips` or
  ImageMagick.

## 0.1.0

- First version: `delegate` (gemini / cursor / copilot / local), `gen-image`, the session-start
  hook, and the delegate and image skills.
