# Conductor

[![CI](https://github.com/furkandvrc/conductor/actions/workflows/ci.yml/badge.svg)](https://github.com/furkandvrc/conductor/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/furkandvrc/conductor)](https://github.com/furkandvrc/conductor/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-0b675e)](#install)
[![Codex plugin](https://img.shields.io/badge/Codex-plugin-10a37f)](#install)

**Your coding agent plans; other models do the volume work.**

Conductor is a plugin for **Claude Code** and **Codex**. The agent you talk to stays the planner
and reviewer. Bulk reading, mechanical edits, second opinions and text chores go to the other
coding agents and models you already pay for (Codex, Cursor, Copilot, Antigravity, OpenCode,
Qwen, Claude Code itself) or to models you host. A local dashboard shows what everything costs,
what each worker did, and how your Claude accounts and computers are doing.

![The Conductor dashboard: status of delegated work, workers, the Claude account in use and paired computers, then a timeline of delegated tasks and the costs](docs/screenshots/overview-dark.jpg)

## What it does

- **Hands work to other models.** Claude (or Codex) briefs a worker, gets back a short report
  instead of the whole transcript, and checks the result. You save tokens on the expensive model
  and use the subscriptions you already have. [More](#hand-work-to-other-models)
- **Keeps every project in one view.** Each project on your computers gets a card: what it is,
  its stage (idea, in development, testing, in review, live), a summary of what is being done in
  it now in the language you work in, and live numbers from App Store Connect, Google Play,
  Firebase, Adapty, RevenueCat, Stripe, Sentry, Steam and more. [More](#projects)
- **Shows every model's cost in one place.** Claude Code sessions, Codex and every delegated
  task, per model, per project, per day. [More](#the-dashboard)
- **Switches Claude accounts at the limit.** With two or more subscriptions, Claude Code moves to
  the next account before the 5-hour or weekly limit stops you, and back when the main one has
  room again. Connectors and the Chrome browser of every account stay usable. [More](#several-claude-accounts)
- **Continues a session on your other computer.** Start on the Mac, carry on on the Windows PC
  with `claude --resume`; conversations and project memory follow you over the local network,
  end-to-end encrypted. [More](#continue-on-another-computer)
- **Lets Claude work on the other computer.** Ask Claude on one machine to look at, read files
  on, run commands on or give a task to the other one, with the permission you set there.
  [More](#work-on-the-other-computer)

## Quick start

In Claude Code:

```text
/plugin marketplace add furkandvrc/conductor
/plugin install conductor@conductor
/conductor:setup
```

`/conductor:setup` checks the requirements, lists the workers you have and how to install the
others, and opens the dashboard at <http://127.0.0.1:4747>. From then on Claude delegates on its
own; you can also ask for it ("have Copilot review this", "use a cheaper model").
Codex, Windows and updating: see [Install](#install).

## Hand work to other models

| Worker | Runs through | Typical use |
|---|---|---|
| `claude` | Claude Code CLI (`claude -p`) | careful reasoning and edits; Codex's worker of choice |
| `codex` | OpenAI Codex CLI (`codex exec`) | hard implementation and debugging |
| `gemini` | [Antigravity CLI](https://antigravity.google) (`agy`): Gemini and Claude models on a Google plan | reading and analysing large codebases |
| `cursor` | [Cursor Agent CLI](https://cursor.com/cli) | well-specified edits, refactors, tests |
| `copilot` | [GitHub Copilot CLI](https://github.com/github/copilot-cli) | independent reviews and second opinions |
| `gemini-cli` | Google Gemini CLI (API key) | 1M-token reading |
| `opencode` | OpenCode (any provider) | edits on any provider/model |
| `qwen` | Qwen Code | coding on Qwen models |
| *your endpoints* | **any number** of OpenAI-compatible APIs: Ollama, LM Studio, vLLM, llama.cpp, OpenRouter… | free or self-hosted text chores |
| *custom CLIs* | any headless CLI, defined in `workers.json` | whatever you configure |

One worker is enough. Turn each on or off and give it a default model and a role on the
dashboard's **Workers** page. The orchestrator never delegates to itself: Claude Code sees Codex,
Cursor and the others; Codex sees Claude Code and the others.

![Workers page: each worker with its status, model, role and an optional model pool](docs/screenshots/workers.jpg)

### How it works

1. A `SessionStart` hook detects the host (Claude Code or Codex). It tells the orchestrator
   which workers are available and what each is good at, excluding the host itself. In Codex it
   also prints the full path of `delegate`.
2. The `conductor:delegate` skill gives Claude the routing table and a protocol: brief the worker
   like a contractor, run it, **verify its work**, escalate when it fails.
3. Claude runs `delegate <worker> "<task>"`. The worker's full transcript goes to a log file;
   only a short `## REPORT` enters Claude's context (`STATUS / ANSWER / CHANGED / UNSURE`, under
   120 words by default), which is where the token savings come from.
4. A `PostToolUse` hook keeps it at that: after several inline file reads since the last
   `delegate` call it reminds Claude, in one line, to hand the next chunk to a worker. How hard
   Claude is pushed (Off, Light, Balanced, Max) is a dashboard setting.
5. A worker can have a **model pool**: e.g. Antigravity with Sonnet 60%, Opus 30%, Gemini 10%.
   Switch models on and off and set their shares on the dashboard's Workers page; `delegate`
   spreads runs in those ratios unless Claude passes `--model`.
6. Workers are **read-only** by default. With `--write` they may edit files, but they can never
   commit or push.

```bash
delegate gemini "Where is authentication handled? List files and entry points."
delegate cursor --write "Add unit tests for src/cart.ts covering discounts; no other files."
git diff --staged | delegate local "Write a one-line conventional commit message."
gen-image "flat green sprout icon" assets/icons/sprout.png --transparent
```

### Endpoints (local or hosted models)

Go to Dashboard → Workers → **Add an endpoint**. You can add as many as you like (Ollama on
another machine, LM Studio, OpenRouter…), each with its own name, URL (with or without `/v1`),
API key or Cloudflare Access token, model and role. **Load models** reads the endpoint's
`/v1/models`; you can also type any model id. **Test connection** tells a Cloudflare block apart
from an auth error.

Secrets are stored in `~/.config/conductor/endpoints.json` with mode 600 and are never sent back
to the browser.

### Custom CLIs

Add any headless CLI to `~/.config/conductor/workers.json`. `{prompt}`, `{model}` and `{dir}` are
substituted per argument, never through a shell. When no model is set, the `{model}` argument and
the flag before it are dropped.

```json
{ "custom": [ { "id": "aider", "label": "Aider", "cmd": "aider",
    "args": ["--message", "{prompt}", "--model", "{model}"],
    "readArgs": ["--dry-run"], "writeArgs": ["--yes-always", "--no-auto-commits"],
    "goodAt": "small, precise edits" } ] }
```

## The dashboard

`conductor-panel open` opens <http://127.0.0.1:4747>. It starts in the background with every
Claude Code session, listens on localhost only, and nothing it reads leaves your machine. It is
in English and Turkish, with light and dark themes.

| Page | What you get |
|---|---|
| **Projects** | every project on your computers: stage, a summary of what is going on, numbers from its stores, analytics, revenue and error services (see [Projects](#projects)) |
| **ASO** | App Store Optimization snapshots: App Store and Play status, 28-day traffic, keyword ranks, changes, findings and warnings; matching apps also appear on their project page |
| **Overview** | one tile per area (delegated work, workers, the Claude account in use, other computers), marked when something needs you; a timeline of every worker's tasks; today's and this month's cost with budgets; daily cost; account limits; recent tasks; projects; a setup checklist |
| **Tasks** | running tasks with a live timer, then every delegated task, searchable; open one for the brief, the report and the full log |
| **Workers** | turn workers on or off, set model and role, model pools, endpoints (add, test, delete), **Re-check** after installing a CLI |
| **Usage** | every model you use (Opus, Sonnet, GPT, Gemini…), whichever tool ran it: cost, tokens and tasks by day, model, tool, project and session, from 24 hours to all time |
| **Accounts** | each Claude account's 5-hour and weekly use with reset times, switch and "make main", switch history, what the account bridge shares |
| **Devices** | pair your other computers, continue their sessions here, and choose what they may do on this one |
| **Office** | [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents): your sessions and workers as pixel characters (optional) |
| **Settings** | orchestrator and one-click install into Claude Code or Codex, delegation level, budgets, prices, **Update Conductor** |

![Usage page: cost per model and per day across Claude Code, Codex and delegated tasks](docs/screenshots/usage.jpg)

**About the cost figures:** they come from Claude Code's own transcripts (`~/.claude/projects`),
priced at Anthropic API list rates. They are an *API-equivalent* figure, useful for comparison,
and not your subscription bill. Each message is counted once, even though Claude Code writes it
on several transcript lines. Prices are editable under Settings → Pricing.

## Projects

The **Projects** page lists every project on this computer and on your paired ones: the folders
Claude Code and Codex worked in, and the git repositories and projects in the usual code folders
(Desktop, Documents, `~/projects`, `~/code`, `~/dev`, `~/src`, Android Studio and Unity folders…;
add your own with `CONDUCTOR_PROJECT_DIRS`). A project on two computers is one card: the same git
remote, or the same folder name. Each computer sends the other its list with the cards, so a
project only on the PC shows on the Mac too, and a change on one shows on the other within two
minutes. Each card shows:

![Projects page: a live game with two parts and App Store, Google Play and Adapty numbers, an app waiting for App Store review with a Turkish summary, a game in development and a Steam playtest (demo data)](docs/screenshots/projects.jpg)

- **What it is and where it stands:** type (app, game, website, service, tool…), platforms and
  stage: idea, in development, testing, in review, live or paused. Type and platforms are guessed
  from the folder (Godot, Unity, Flutter, React Native, Xcode, Android, web) until you set them.
- **What is going on now:** after you work in a project, Claude Haiku reads the latest requests and
  replies of its sessions and writes two or three sentences, in the language you write in there.
  A note written by you, Claude or Codex takes its place until the next summary.
  `CONDUCTOR_PROJECT_SUMMARY=off` turns the automatic summaries off.
- **Where it lives:** the computers it is on, its branch, uncommitted and unpushed changes, when it
  was last worked on.
- **Numbers from its services**, refreshed every 30 minutes:

| Connection | What it shows | What it needs |
|---|---|---|
| GitHub | open issues and PRs, stars, CI, latest release | nothing: the `gh` CLI, for any project with a GitHub remote |
| App Store Connect | review state of the latest versions, rating, latest review, downloads and proceeds of the last 7 days | an API key (.p8), issuer and key id, app id; vendor number for sales |
| Google Play | each track's release and rollout, rating and latest review | a service account with access in Play Console, package name |
| Firebase / Google Analytics | active and new users (28 days), today, right now | a service account with access to the GA4 property, or a signed-in Google user's key (`gcloud auth application-default login`) |
| Adapty | revenue, MRR, active subscriptions and trials, installs (30 days) | the secret API key |
| RevenueCat | the overview metrics (MRR, revenue, active subscriptions…) | a v2 secret key, project id |
| Stripe | revenue and payments (30 days) | a restricted read key |
| Sentry | unresolved issues, issues seen today, the top one | an auth token, organization, project |
| Vercel | state of the production and latest deployments | a token, project id |
| Steam | players right now, reviews or recommendations, release date | the app id |
| itch.io | views, downloads, purchases | an API key |
| Any JSON API | the fields you pick from any JSON endpoint | URL, optional header |
| Command | whatever a script in the project prints | a command; Claude can write the script |

Click a card for the project's page: the summary and its latest sessions, every number by service,
the connections, the computers and paths with git state, and the details you can edit. **Connect a
service** opens every service as a tile with its logo; pick one, fill in what it asks (the page
says where to find each key), and **Save and test** shows what it returned.

![A project page: summary and latest sessions, numbers from Adapty, Google Play and App Store Connect, and on the side the computers and folders of the project and its two parts (demo data)](docs/screenshots/project.jpg)

![Connect a service: every service as a tile with its logo, grouped into code, stores, analytics, revenue, errors, hosting and anything else; the connected ones are marked (demo data)](docs/screenshots/connect.jpg)

**Parts:** a product often lives in several repositories, such as the app, its backend, its
website. On the app's page, **Add as a part** folds the others in: one card, their numbers,
sessions and computers on one page, each part still with its own connections. **Separate** undoes
it.

Keys stay in `~/.config/conductor/integrations.json` (mode 600) on the computer you entered them
on, and never reach the browser. Paired computers exchange the cards and the latest numbers, not
the keys, so both show the same thing.

Claude Code and Codex keep the cards current with `conductor-project` (the session-start message
tells them how):

```bash
conductor-project                                   # this folder's card
conductor-project set kind=game stage=test platforms=ios,android \
  note="TestFlight build 1.3 is out; waiting for feedback before the store submission"
conductor-project set part-of=../my-app                # this folder is a part of my-app
conductor-project list
```

### App Store optimization

The `aso` skill audits a game's or app's store listings on the App Store and Google Play (metadata,
keywords per country, screenshots, ratings, localization), plans Google Ads App campaigns and
applies approved metadata changes after a dry-run diff. It needs a separate `aso` command-line
tool on the PATH; without it the skill does nothing.

## Several Claude accounts

If you have more than one Claude subscription, Conductor can move Claude Code to the next one
when the active account reaches its 5-hour or weekly limit.

```bash
claude-account add main          # save the account Claude Code is signed in with now
claude-account login second      # sign another account in (browser); the current one stays
claude-account status            # usage of every account, which one is active
claude-account use second        # switch by hand
```

After that it is automatic: every few minutes (`CONDUCTOR_ACCOUNT_POLL`, default 300 s) a hook
on your prompts and the dashboard server in the background read each account's usage, and switch
before the active one runs out; a rate-limit error switches at once. Reading usage costs no
tokens. As soon as the main account (the first one saved; `claude-account primary <name>` to
change it) has room again, it switches back to it, also when its 5-hour or weekly window resets
earlier than announced: conductor refreshes an idle account's sign-in when it expires so its
usage stays current (`CONDUCTOR_ACCOUNT_REFRESH=0` turns that off).

Work that a limit stopped carries on by itself after the switch. A Claude Code session whose turn
stopped on the limit is woken with "continue where you left off" once the account has been
switched (once per session per 10 minutes, so it cannot loop; `CONDUCTOR_ACCOUNT_RESUME=0` turns
it off). A `delegate claude` run that stopped on the limit is run once more on the new account,
told to check what the first run already did. A desktop notification tells you. Only the Claude sign-in changes: MCP server sign-ins, settings, plugins,
history and memory stay the same. New sessions and `delegate` runs use the new account straight
away; a session that was already running picks it up at its next token refresh, or with `/exit`
and `claude --continue`. Saved sign-ins live in the macOS Keychain (elsewhere in
`~/.claude/conductor/accounts/`, mode 600). Turn it off with `CONDUCTOR_ACCOUNTS=0`.

![Accounts page: two Claude accounts with their 5-hour and weekly use, the one in use highlighted](docs/screenshots/accounts.jpg)

### Connectors and Chrome of your other accounts

claude.ai connectors (Figma, Notion, Google Drive, Atlassian, Meetings…) are added per claude.ai
account, and the Claude in Chrome extension pairs with the account it is signed in to. So the
connectors you added on your work account, or the browser whose extension is signed in to it, are
missing from a session that runs on your personal account, and vanish when Conductor switches
accounts.

Conductor's **account bridge** keeps them all in every session, by default, as soon as two
accounts are saved. It is an MCP server shipped with the plugin (`accounts`). It offers:

- for every saved account other than the one Claude Code is using, that account's connectors
  which the active account does not have itself, as `<account>_<connector>__<tool>` (e.g.
  `second_figma__get_screenshot`). Calls go through Anthropic's MCP proxy with that account's
  sign-in, the same way Claude Code calls them;
- for every account with a browser connected (the active one too), the Chrome browser whose
  Claude extension is signed in to it, as `<account>_chrome__<tool>` (e.g.
  `second_chrome__navigate`), by running Claude Code's own `claude --claude-in-chrome-mcp` with
  that account's sign-in. It starts on the first browser call.

Neither sends a model request, so **an account at its usage limit still serves its connectors and
its browser**. When the active account changes, the connector tools follow (the bridge tells
Claude Code the list changed); the active account's own connectors are left to Claude Code.

**The browser follows the session, not the account.** The built-in `claude-in-chrome` tools reach
the browser of whichever account Claude Code is signed in with. If Conductor switches accounts
while a session is working in a browser, those tools would suddenly reach the *other* account's
Chrome, without the session's tabs, pages and sign-ins. A `PreToolUse` hook (`lib/chromeguard.js`)
remembers which account a session's browser work started on; after a switch it turns the
built-in call away and points the model at the same tool on the original browser
(`<old account>_chrome__<tool>`), which keeps working through the bridge. If that browser is no
longer connected, the session simply follows the switch.

```bash
claude-account connectors   # what the bridge offers right now, and why anything is skipped
```

Tool results from another account's connector are sent to the model on the account in use. If
the two accounts belong to different organizations with data rules (ZDR, residency), decide
whether that is fine; turn the bridge off with `CONDUCTOR_ACCOUNT_CONNECTORS=0`, or only its
browser part with `CONDUCTOR_ACCOUNT_CHROME=0` (both are also switches on the dashboard).

## Continue on another computer

Start a session on your Mac, continue it on your Windows PC (or the other way round, or Linux).
Turn on sync on the **Devices** page of both computers. They need Claude Code, this plugin and
Node.js 18+, and the same Wi-Fi or network. They find each other on their own. Pair them once:

1. Click **Pair** on one of them.
2. Both screens show the same six-digit code. Accept on both.

From then on each computer reads the other's new conversation lines every 15 seconds. The
**Continue here** list shows the other computer's recent sessions, with a command to copy, such
as `cd "C:\Users\you\code\game" && claude --resume <id>`. Running it there picks the
conversation up where it stopped. `/resume` in Claude Code lists the session too.

- **What moves.** Sessions are taken from the last 14 days (`CONDUCTOR_SYNC_DAYS`) and only from
  projects that are on both computers. Two folders count as the same project when they have the
  same git remote, or the same folder name when there is no remote. Clones in the usual places are
  found by themselves; any other folder can be linked on the page. For each such project these
  move:
  - the session transcripts, with their subagents and saved tool outputs;
  - the project's auto-memory.
- **Paths.** Paths inside the moved files are rewritten to this computer's project folder and home
  directory, so the model works on the right files here.
- **What does not move.** The code itself: push and pull with git as usual. The page warns when
  the two computers are on different commits or have uncommitted changes. `/rewind` checkpoints
  and the up-arrow prompt history also stay on the computer that made them.
- **Merging.** Transcripts are merged line by line and never overwritten. A session continued on
  both computers at once keeps both branches, as with `/rewind`. For memory files the newer copy
  wins. Deleting a memory file is not passed on.
- **Security.** Sync is off until you turn it on. It then listens on port 4749 (TCP for sync, UDP
  for discovery; `CONDUCTOR_SYNC_PORT`) on the local network.
  - Only paired computers get an answer, and each computer only reads from the other.
  - Pairing uses X25519 keys with a commit-then-reveal exchange, so a device in the middle cannot
    make the two codes match.
  - Every request and reply is encrypted with AES-256-GCM and bound to its sender, direction and
    request, with timestamps and nonces against replay.
  - **Unpair** forgets the other computer on both sides.
- **Platform and network notes.**
  - **Windows** asks once whether Node.js may use the network: allow private networks.
  - **macOS** may ask whether to allow local network access.
  - Networks that isolate their devices, such as guest Wi-Fi, block sync. If discovery is blocked
    but the computers can reach each other, pair by IP address.
- **Uptime.** Sync runs inside the dashboard, so it works while the dashboard runs. The dashboard
  starts with every Claude Code session.

![Devices page: a paired Windows PC with its recent sessions and the command to continue each one here](docs/screenshots/devices.jpg)

## Work on the other computer

Paired computers can also hand each other work. Ask Claude on the Mac "why don't the workers show
up on the PC?" or "run the tests on the Windows machine", and it uses the `device_*` tools instead
of asking you to copy commands and output back and forth. It works both ways.

What a paired computer may do is set **on the computer the work happens on**: Devices → *What
paired computers may do here*.

| Level | Allows |
|---|---|
| **Off** (default) | nothing |
| **Read** | system and Conductor details (OS, versions, workers and where they were found, projects, PATH), listing folders, reading files |
| **Full** | read, plus running shell commands (PowerShell on Windows, the login shell elsewhere), writing files and giving Claude Code a task there (`claude -p`, permissions bypassed) |

- **Long work keeps running there.** Commands and Claude Code tasks get a job id; Claude polls it
  with `device_job` and can stop it with `device_stop`. At most four run at once on a computer.
- **Credentials stay put.** Reading and writing never reach SSH keys, cloud CLI logins (AWS, Azure,
  gcloud, kube, docker, gh), `.env` files, private keys, `.netrc`/`.npmrc`, Claude's own sign-in or
  this plugin's sync identity, whatever the level, symlinks included. A shell command can reach
  them, which is why commands need **Full**.
- **Everything is logged.** Each call is written to `~/.claude/conductor/sync/remote.log` and
  listed on the Devices page; commands, writes and tasks also raise a notification.
- The tools come from the plugin's `devices` MCP server and appear when sync is on. Codex has no
  MCP servers in its plugins, so they are Claude Code only.

## Office (optional)

With `pixel-agents` installed, opening the Office page starts it and seats every available worker
at a desk. Each `delegate` run makes that character work; it returns to idle afterwards.

Conductor makes three changes to Pixel Agents:

- It enables `watchAllSessions` in `~/.pixel-agents/config.json`, because workers are external
  sessions.
- It patches the UI so characters are labelled by name (Claude, Gemini, Cursor, Codex, …) instead
  of routine status text. Statuses that need you, "Needs approval" and "Waiting for input", still
  show under the name, and the label moves above a character's speech bubble so both are visible.
- It maps every worker to an office **area** named `Workers`, or `CONDUCTOR_OFFICE_AREA`. Paint
  that area in the layout editor (Layout → Areas) around some desks; workers then sit there,
  while Claude sessions prefer seats outside any area.
- It raises Pixel Agents' request size limit from 64 KB to 16 MB, so large tool calls are not
  dropped.
- It hides background sessions that are not your work. By default these are claude-mem's observer
  sessions; choose the folders with `CONDUCTOR_OFFICE_HIDE` in `conductor.env` (comma-separated,
  or `none`).

The patch is rebuilt from the pristine bundle at every office start, so it survives
`npm update -g pixel-agents`.

Pixel Agents asks for a one-time approval before it adds its hooks to `~/.claude/settings.json`.
That approval is yours to give in its UI.

## Install

### Claude Code

From GitHub:

```text
/plugin marketplace add furkandvrc/conductor
/plugin install conductor@conductor
/conductor:setup
```

From a local clone:

```bash
git clone https://github.com/furkandvrc/conductor
claude plugin marketplace add ./conductor
claude plugin install conductor@conductor
```

**Requirements:**
- macOS, Linux or Windows (with Git for Windows, which Claude Code needs there anyway)
- `bash`, `curl`, `python3`, and Node.js 18 or later
- At least one worker: `agy`, `cursor-agent`, `copilot`, `codex`… signed in once
  interactively; or an OpenAI-compatible endpoint
- Optional: `uv` for transparent PNGs, ImageMagick for image conversion on Linux, and
  `npm install -g pixel-agents` for the office

### Codex

To install from GitHub:

```bash
codex plugin marketplace add furkandvrc/conductor
codex plugin add conductor@conductor
```

Or use Dashboard → Settings → Orchestrator → **Install Conductor** next to Codex.

Approve the plugin's hook the first time Codex asks. From then on, Codex starts each session as
the orchestrator and can hand work to Claude Code and the other workers. Codex does not put
plugin executables on PATH, so the hook gives it the full path of `delegate`.

### Windows

Install exactly as above, in Claude Code on Windows. Workers installed with npm, winget, scoop or
a PowerShell script are found wherever they are on the PATH; after installing one while the
dashboard runs, press **Re-check** on the Workers page. The first time sync is turned on, Windows
asks whether Node.js may use the network: allow private networks.

### Updating

Dashboard → Settings → **Update Conductor** updates the plugin in Claude Code (and in Codex when
it has it) and restarts the dashboard on the new version. The same from a terminal:

```bash
claude plugin marketplace update conductor
claude plugin update conductor@conductor
```

A running dashboard notices a newer installed version by itself within a minute.

## Commands

| Command | Purpose |
|---|---|
| `delegate <worker> [--write] [--model M] [--timeout S] [--dir D] "<task>"` | run a worker; stdin is appended as context |
| `delegate status` | every known worker: enabled, installed, configured |
| `delegate list [--for claude\|codex]` | usable workers and their roles, excluding the given host |
| `delegate models <worker>` | models a worker offers |
| `gen-image "<prompt>" out.png [--transparent] [--variants N]` | generate an image into the project via Antigravity |
| `conductor-panel [open\|start\|stop\|restart\|status]` | control the dashboard |
| `conductor-panel office [start\|stop\|status]` | control Pixel Agents on port 4748 |
| `claude-account add\|login\|list\|status\|use\|remove [name]` | rotate between Claude accounts when one hits its limit (see below) |
| `conductor-project [set key=value… \| list]` | the dashboard card of the project in this folder (see [Projects](#projects)) |
| `claude-account connectors` | the other accounts' connectors and Chrome browser this session reaches (account bridge) |

The plugin puts these commands on Claude's PATH. To use them in your own shell, link them, for
example: `ln -s "$PWD/bin/"* ~/.local/bin/`.

## Configuration

Everything can be set from the dashboard. These are the underlying files:

| Path | Contents |
|---|---|
| `~/.config/conductor/conductor.env` | `CONDUCTOR_ORCHESTRATOR` (auto, claude, codex…), `CONDUCTOR_DELEGATION` (off, light, balanced, max), `CONDUCTOR_REPORT` (brief, full), `CONDUCTOR_TIMEOUT`, `CONDUCTOR_MAX_LINES`, `CONDUCTOR_PIXEL`, `CONDUCTOR_PANEL_AUTOSTART`, `CONDUCTOR_OFFICE_AUTOSTART`, `CONDUCTOR_OFFICE_HIDE`, `CONDUCTOR_BUDGET_DAILY` / `_MONTHLY`, `CONDUCTOR_ACCOUNTS`, `CONDUCTOR_ACCOUNT_THRESHOLD`, `CONDUCTOR_ACCOUNT_RETURN`, `CONDUCTOR_ACCOUNT_POLL`, `CONDUCTOR_ACCOUNT_REFRESH`, `CONDUCTOR_ACCOUNT_RESUME`, `CONDUCTOR_ACCOUNT_CONNECTORS`, `CONDUCTOR_ACCOUNT_CHROME`, `CONDUCTOR_SYNC`, `CONDUCTOR_SYNC_NAME`, `CONDUCTOR_SYNC_PORT`, `CONDUCTOR_SYNC_DAYS`, `CONDUCTOR_REMOTE` (off, read, full), `CONDUCTOR_PROJECT_SUMMARY` (auto, off), `CONDUCTOR_PROJECT_DIRS` (more folders that hold projects) |
| `~/.config/conductor/workers.json` | per-worker `enabled` / `model` / `goodAt` / `pool` (`[{ model, weight }]`), plus `custom` CLI definitions |
| `~/.config/conductor/projects.json` | project cards (type, stage, platforms, notes); shared with paired computers |
| `~/.config/conductor/integrations.json` | project connections with their keys (mode 600; stays on this computer) |
| `~/.config/conductor/endpoints.json` | OpenAI-compatible endpoints with their secrets (mode 600); a 0.2 `local.env` is migrated automatically |
| `~/.config/conductor/pricing.json` | price overrides per model |
| `~/.config/conductor/aso.json` | ASO `statusPath` plus daily job settings (`dailyEnabled`, local `dailyTime`, and `dailyCommand`); set them in Settings → ASO. Defaults: enabled at 09:30, `~/Documents/projects/aso-analytics/scripts/daily.sh`, and status at `~/Documents/projects/aso-analytics/data/status.json`. The dashboard runs the job and offers Run now. |
| `~/.claude/conductor/` | `logs/`, `runs.jsonl` (one record per task), `usage-index.json`, server logs, `sync/` (this computer's sync key, paired computers, progress; mode 600) |

Environment variables: `CONDUCTOR_PANEL_PORT` (4747), `CONDUCTOR_OFFICE_PORT` (4748), and
`CONDUCTOR_PIXEL_CONFIG=0` to stop Conductor from enabling Pixel Agents' "Watch All Sessions".

## Security and privacy

- **Network:** the dashboard binds to 127.0.0.1 and rejects foreign `Host` headers (DNS
  rebinding). State-changing requests need a same-origin custom header (CSRF).
  Session sync, when you turn it on, is the only part that listens on the local network; it
  answers paired computers only, over an encrypted channel (see
  [Continue on another computer](#continue-on-another-computer)).
- **Remote access:** off by default. When you allow it on a computer, only computers paired with it
  can use it, at the level you chose there, and every call is logged (see
  [Work on the other computer](#work-on-the-other-computer)).
- **Settings files:** values written to the env files are validated against a strict character
  set, because `delegate` sources them.
- **Logs:** they are served only from the plugin's log directory.
- **What workers see:** workers get your task text and whatever files they read, and their
  providers' terms apply. The delegate skill tells Claude never to pass secrets to workers.

## Development

```bash
scripts/selftest.sh   # syntax checks, unit tests, plugin validation
```

The dashboard has no build step and no dependencies: `dashboard/server.js` plus `dashboard/lib/*`
(Node) serve `index.html`, `app.js`, `app.css` and `i18n.js`. To add a UI language, add a
dictionary in `dashboard/i18n.js`.

## License

MIT. Pixel Agents is a separate MIT project by its authors; Conductor only talks to it.

---

### Türkçe özet

Conductor, Claude Code ve Codex için bir eklenti. Konuştuğun ajan planlar ve kontrol eder; çok
dosya okuma, toplu düzenleme, ikinci görüş ve commit mesajı gibi hacimli işler zaten ödediğin
diğer ajanlara gider: Codex, Cursor, Copilot, Antigravity, OpenCode, Qwen, Claude Code ve
istediğin kadar OpenAI uyumlu uç nokta (Ollama, LM Studio, OpenRouter…). Worker yalnızca kısa bir
rapor döndürür, böylece pahalı modelin token'ı korunur.

**Kurulum:** Claude Code'da `/plugin marketplace add furkandvrc/conductor`,
`/plugin install conductor@conductor`, sonra `/conductor:setup`. Panel
<http://127.0.0.1:4747> adresinde açılır; Türkçe ve İngilizce, açık ve koyu tema. Güncellemek
için Ayarlar → **Conductor'ı güncelle**.

**Panel:** Genel Bakış her alanı tek bakışta gösterir (devredilen işler, hazır worker'lar,
kullanılan Claude hesabı, diğer bilgisayarlar); dikkat isteyen kutu renklenir. Görevler,
Worker'lar, Kullanım (tüm modellerin maliyeti), Hesaplar, Cihazlar, Ofis ve Ayarlar sayfaları
soldaki menüde amaçlarına göre gruplanır.

**Birden fazla Claude hesabı:** `claude-account add main`, `claude-account login second`. Aktif
hesap 5 saatlik ya da haftalık limite gelmeden Conductor Claude Code'u sıradaki hesaba geçirir,
ana hesapta yer açılınca geri döner; limitte duran iş kendiliğinden devam eder. Her hesabın
claude.ai bağlayıcıları (Figma, Notion, Drive…) ve Chrome'u her oturumda kullanılabilir.

**Başka bilgisayarda devam:** iki bilgisayarda da (Mac, Windows ya da Linux, aynı ağda) panelin
**Cihazlar** sayfasından eşitlemeyi aç ve bir kez eşleştir (iki ekranda aynı altı haneli kod).
Ortak projelerin konuşmaları ve proje hafızası, yollar o bilgisayara çevrilerek karşıya geçer;
**Burada devam et** listesindeki `claude --resume` komutuyla kaldığın yerden sürer. Kod git ile
taşınır. Uçtan uca şifreli (X25519 + AES-256-GCM).

**Diğer bilgisayara iş verme:** Mac'teki Claude'a "PC'de worker'lar neden görünmüyor?" ya da
"testleri Windows'ta çalıştır" dediğinde `device_*` araçlarıyla diğer bilgisayara bakar, dosya
okur, komut çalıştırır ya da oradaki Claude Code'a görev verir; iki yönde de çalışır. İzni işin
yapılacağı bilgisayar verir: **Cihazlar** → *Eşleşmiş bilgisayarlar burada ne yapabilir* (Kapalı
varsayılan, Okuma, Tam). Kimlik bilgileri hiçbir seviyede okunamaz; her çağrı kaydedilir.

**Projeler:** Projeler sayfası iki bilgisayardaki tüm projeleri tek kartta toplar: türü (uygulama,
oyun, site…), aşaması (fikir, geliştirmede, testte, incelemede, yayında), son oturumlardan senin
dilinde yazılmış "şu an ne yapılıyor" özeti ve bağlı servislerden canlı rakamlar: App Store
Connect (inceleme durumu, puan, indirme, gelir), Google Play (sürümler, puan), Firebase / Google
Analytics (kullanıcılar), Adapty, RevenueCat, Stripe (gelir), Sentry (hatalar), Vercel, Steam,
itch.io, GitHub ve her JSON API ya da komut. Projeler Claude Code ve Codex oturumlarından ve olağan
kod klasörlerinden (Masaüstü, Belgeler, ~/projects…) kendiliğinden bulunur; her bilgisayar
listesini eşleştiği bilgisayara gönderir, aynı proje tek kart olur. Karta tıklayınca projenin
sayfası açılır; **Servis bağla** her servisi logolu bir kutu olarak gösterir. Ayrı repolardaki
backend, web sitesi gibi parçalar **Parça olarak ekle** ile tek projede toplanır. Anahtarlar
girildikleri bilgisayarda kalır (mode 600). Claude ve Codex kartları
`conductor-project set stage=test part-of=<proje> note="…"` ile güncel tutar.
