# Websites Command Center

A private, single-owner dashboard for six separate website systems. Built for **Cloudflare Pages + Pages Functions + one D1 database**. No production npm dependencies, frontend API keys, model subscriptions, WordPress passwords or scheduled writes.

| Workspace | What you can do |
| --- | --- |
| Overview | Compare 7/28-day Google search windows, inspect coverage and AI referral sessions, see what is **waiting for you** across the six engines and the next decisions per site. |
| Inbox | Everything the engines ask of you, read from their own GitHub issues: AEO drafts to approve or reject (with each before/after), ACE and LinkForge alerts with the engine's own fix, pages ACE can undo or rebuild, failing workflows. Decide in one place; the engine does the work. Your private review notes live here too. |
| Websites | Sort and filter 22 registered domains. Inspect page/query matches, indexation, AI referrals vs citations, backlinks, revenue-feed state, and revision-pinned sources. Nine core properties have search adapters. The other 13 are LinkForge-only. |
| Engines | Inspect GitHub main commits, latest main CI and its actual commit, open PRs, the health of **every** workflow on main (with GitHub's own failure notes, e.g. a missing secret), application reports and runner heartbeats. Open native consoles. Optional, narrowly scoped remote actions (run now, pause, resume, retry failed CI) are below. |
| Coordination | **Conflict radar**: which WordPress writers are running now, which writer runs actually overlapped in the last 72 hours, and who takes the shared page locks. Also reported overlaps, partner heartbeats and active reservations. Pause new reservations globally, per website or per engine. Reconcile uncertain effects with read-back evidence. |
| Activity | Review and export the latest 120 events. No outbound automation runs on viewing a page. |

**Boundary:** this is not a replacement WordPress publisher. Existing external schedulers keep their current behavior. A reservation only protects a participant that actually calls the protocol and enforces a conditional write at its destination. Keep one live writer per shared resource until onboarding passes. See [runner integration](docs/coordination.md).

## Deploy on Cloudflare Pages

1. In Workers & Pages, create a **Pages** project from this GitHub repository. Production branch: **main**. Framework: **None**. Root: leave blank (repository root). Build command: **npm run build**. Output directory: **dist**. Select Node 24 (the repository also sets `.node-version`). Keep the root `functions/` directory in the checkout. Dragging only the static folder into Pages will omit the API.
2. Create a **new, empty D1 database**, e.g. `websites-command-center`. In the Pages project's production bindings add a D1 database named **DB** pointing to it. Do not bind a database already used by another app. Use a single production primary; don't enable read replication for this database.
3. Set these **production-only** values under Settings → Variables and Secrets. Do not put keys in your repository. An initial build without configuration displays a locked setup screen, never a public demo.

   | Name | Type | Value |
   | --- | --- | --- |
   | `WCC_ORIGIN` | Plain variable | Exact final HTTPS origin, e.g. `https://websites-command-center.pages.dev` **only if this is the hostname assigned to your project**. No path or trailing slash. Other aliases and previews stay locked. |
   | `WCC_ADMIN_KEY` | Encrypted secret | Unique, password-manager generated owner secret, 32–512 characters. Store it privately. Use this same key to sign in. |

4. Redeploy after setting bindings and secrets. D1 initializes its tables on first use, and the owner's first page view adds the read-saving indexes and change counters; no manual migration is required. `npm run schema --silent` prints the SQL for inspection. Use a recent Pages Functions compatibility date. No Node compatibility flag is needed.
5. Check the real URL, sign in, and let the first source sync finish. Inspect **Overview → Coverage** and **Engines**. The first run should show the six repositories and report dates or explicit source errors. **0 runners reporting is expected until the clients are installed**, not a failed dashboard deployment.

Optional pre-login verification: `node scripts/check-deployment.mjs https://YOUR-ACTUAL-HOST` checks the HTML, CSP, declared bindings and a 401 for private data. It does **not** prove GitHub, D1 writes or external runners. If Cloudflare Access protects the site, run the equivalent checks in an authorized browser; do not remove Access to make this script pass.

**D1 quota:** `/api/setup` verifies that the settings are present; it does not run a D1 query. The Workers Free daily D1 read and write limits are shared by **every app in the Cloudflare account** and reset at midnight UTC; a new database, key rotation or redeploy does not reset them. The page checks for changes every two minutes while it is visible; an unchanged check reads 3 rows and a changed one only the parts that changed (triggers count changes per table, and history is read from its last number on). Measured in workerd with `npm --prefix qa run reads`: a page left visible for 18 hours reads about 14,000 rows a day, or 34,000 with runners making 170 reservations a day; opening it costs about 220. [Every query and its cost](docs/d1-reads.md). When the limit is reached anyway (usually by another app in the account), **sign-in and viewing keep working**: sessions are signed rather than stored, Sync reads GitHub live, and the browser keeps its last copy of each source. An open page says so and asks nothing by itself until 00:00 UTC. Only holds, review notes, GitHub actions and Inbox decisions, runner coordination and the activity log pause, with the reset time shown. Rehearse it locally with `node scripts/dev.mjs --d1-quota`. See [Cloudflare's quota enforcement notice](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/).

### GitHub credentials and safe remote management

The six configured repositories are read from their public GitHub endpoints. Public API limits are shared. For reliable syncing set a fine-grained **GITHUB_READ_TOKEN** secret, restricted to these six repositories with read-only **Contents**, **Actions**, **Issues**, **Pull requests** and metadata. No admin, secrets, workflow-file write or repository write permissions are needed. Public report files use GitHub's raw content service pinned to a commit and never receive the token. If reports become private, raw reads fail closed and need a private-source adapter; do not make a private repository public to restore this feed.

Default mode has **zero GitHub mutations**. To permit the controls below, set both **WCC_ENABLE_ACTIONS** to exactly `yes` and **WCC_ACTIONS_TOKEN** to a *different*, encrypted, fine-grained token with only **Actions: read/write**, **Issues: read/write** (for AEO's comment commands) and required metadata for those repositories. Create it under your own account: AEO only reads commands from the repository owner's comments. Keep the read token as well. Limit both tokens to the shortest necessary lifetime. Removing the write token and redeploying turns off these controls.

- **Run now** starts one registered scheduler workflow on `main` with fixed inputs (AEO autopilot runs as a wake-up, so it does only what is due). It does what a scheduled run does under that engine's own gates, quotas and approvals. It is refused while the same workflow is queued or running, while a hub hold covers the engine, and, for a WordPress writer, while any other WordPress writer (AEO autopilot, ACE daily-boxes, weekly-audit, expiry-guard or control, Index hosted runner) is queued or running. The check runs at preview and again at confirmation. "Accepted" means GitHub queued it, not that it finished.
- **Pause** a registered workflow, not an arbitrary workflow. Disabling affects all triggers on that workflow, not work already running. Paired wake-up jobs must be reviewed separately.
- **Resume** only a workflow whose disable command this hub previously verified. Normal schedules, including scheduled external effects under that source engine's policy, can return. Always inspect its current code first.
- **Retry failed CI jobs** only for the registered CI file's latest failed push on the current main commit. A retry consumes GitHub Actions minutes. Accepted is not passed.
- **Inbox decisions** post exactly the one-line command the engine documents on its own issue, or start ACE's `control.yml` for one page: `/approve N`, `/reject N`, `/approve-all` on an AEO drafts issue; `/pause site`, `/resume site` on AEO's inbox; `undo-change` or `rebuild-box` for a page an ACE alert lists, on one of the nine core sites. The draft numbers are resolved against the live issue at preview and again at confirmation, so a list AEO rewrote in between is refused; AEO itself refuses a draft whose content changed. A page action is refused while AEO or Index Engine is writing (they do not take ACE's page locks). Approvals and page actions require a tick that you checked the before/after or the live page, as the engines ask.
- A server-side preview pins the head, workflow ID and state for 90 seconds. A session-bound, single-use confirmation (one click in the review drawer), second GitHub read and D1 command claim are required. The hub checks the resulting workflow state when possible. A lost response requires reconciliation, never an automatic retry; a 4xx refusal is recorded as rejected. No free-form comment or dispatch input, merge, direct content publishing, link outreach or arbitrary shell endpoint exists.

### Conflict radar

The six repositories run independently, and three of them (AEO, Amazon Engine, Index Engine) hold WordPress logins for the same eight sites. The radar reads, without any runner installation:

- **Running now**: every queued or running WordPress-writer workflow.
- **Overlapping writer runs**: pairs of executed runs from different GitHub concurrency groups whose run intervals intersected in the last 72 hours. Same-group runs are serialized by GitHub and never counted; skipped runs never reached a write. Each pair is labelled *Page locks* (both take ACE's shared locks), *No shared lock* or *Unverified*.
- **Shared page locks**: the `ace-locks` branch of amazon-optimization, which ACE's writers must hold before a live save. It shows lock activity, the identities that wrote locks (only amazon-optimization's own workflow token can appear as `github-actions[bot]`) and any page still held. If only ACE appears, AEO and Index Engine saves are not coordinated with ACE; fix that at source in aeo-optimization with the `AEO_LOCKS_URL` and `AEO_LOCKS_TOKEN` secrets and the `AEO_SHARED_LOCKS=enforce` variable.

GitHub starts scheduled runs late or drops them, so the radar uses actual run intervals, not cron expressions. Overlap means two processes were live at once, not proof that they edited the same post. It refreshes every 5 minutes on sync and after every GitHub action.

### Engine inventory

| Engine | Data / control surface |
| --- | --- |
| [Index Engine](https://github.com/douphealth/index-engine) | Main, CI, PRs, hosted runner workflow. A local Windows schedule remains separate. |
| [AEO Optimization](https://github.com/douphealth/aeo-optimization) | Search Console, inspected URLs, GEO, sibling overlap and run reports; autopilot and tick workflows. |
| [Amazon Optimization](https://github.com/douphealth/amazon-optimization) | Circuit breaker and revenue-feed state; weekly audit, daily boxes and expiry guard workflows; shared page-lock store (`ace-locks`). No raw earnings imported. |
| [Backlink Command Center](https://github.com/douphealth/backlink-command-center) | Selected LinkForge counts, website coverage, lost/live links and two scheduler files. No contact vault or recipients imported. |
| [GrowthPilot AI](https://github.com/douphealth/growthpilot-ai) | Main, CI, PRs, native console and optional heartbeat. Its own application controls its runtime. |
| [Hermes Control Plane](https://github.com/douphealth/alexios-hermes-control-plane) | Main, CI, PRs and optional heartbeat. Temporal, deployment and owner approvals remain separate. |

**Workflow health** reads the latest run on `main` of every workflow in the six repositories, not only the registered schedulers, so a broken job outside the allowlist (for example a coordination publisher missing its secrets) still reaches the overview. A failure counts as live for 30 days; older ones show as history. For up to three failing workflows per engine the hub also reads GitHub's job annotations and shows the actionable lines. Without `GITHUB_READ_TOKEN` only the registered workflows are read, because anonymous GitHub limits are shared across Cloudflare's egress addresses; the overview says so.

View status and operational evidence separately. A green CI badge does not prove a deployment or a working runner. The allowlist is in [src/registry.js](src/registry.js), not browser-supplied. While the page is open and visible, any source past its refresh window is re-read in the background (the Inbox and radar every 5 minutes, engine metadata every 15, website reports hourly); **Sync data** refreshes everything at once. There is no server-side recurring job. Public quotas may require an authenticated read token. [Measurement rules](docs/evidence.md).

## Hands-off setup

The engines already run on their own GitHub schedules; this dashboard watches them and takes decisions to them. What still keeps them from coordinating without you is four owner-only settings, each a credential that only the owner can create. The Overview's **Hands-off setup** panel checks each one against evidence, not settings: AEO's own coordination report (`data/connections.json`: its lock mode and whether it reads Index Engine's claims per site), Index Engine's "Publish coordination claims" runs, and this deployment's configuration. A step turns green only once it has landed.

| Step | Where | What it fixes |
| --- | --- | --- |
| 1. Index Engine claims | `douphealth/index-engine` secrets `DASHBOARD_URL`, `ENGINE_TOKEN` (values in the PC's `Index-Engine-Dashboard.json`) | AEO learns which pages Index Engine is working on before it changes them |
| 2. AEO shared locks | `douphealth/aeo-optimization` secrets `AEO_LOCKS_TOKEN` (fine-grained, Contents read/write on `amazon-optimization` only) and `AEO_LOCKS_URL` = `github://douphealth/amazon-optimization@ace-locks` | AEO takes the same page locks as ACE, so ACE stops editing a page AEO holds. AEO stays in `observe` (no save blocked) until its report says ready; only then set `AEO_SHARED_LOCKS=enforce`. Never set `enforce` without the token: AEO then refuses every save |
| 3. Read token | Cloudflare secret `GITHUB_READ_TOKEN` | Reliable syncs and every workflow checked |
| 4. Inbox buttons | Cloudflare `WCC_ENABLE_ACTIONS=yes` and `WCC_ACTIONS_TOKEN` | Approve, reject, undo and rebuild act from the Inbox |

Steps 1 and 2 are scripted. On the PC that runs Index Engine, with `gh` signed in as the owner:

```powershell
pwsh -File scripts/setup-autonomy.ps1           # report only, changes nothing
pwsh -File scripts/setup-autonomy.ps1 -Apply    # asks before each missing step
pwsh -File scripts/setup-autonomy.ps1 -Enforce  # later: enforce locks, only if AEO reports ready
```

The script refuses step 1 while the PC's Index Engine lacks the data-only updater, proves the lock token can write (an unreferenced blob: no commit, branch or workflow run) before storing it, and passes tokens through standard input, never the command line, a log or a file. Step 3 and 4 values live in the Cloudflare account that hosts the dashboard; the script prints them with pre-filled token links.

**Still yours by design:** AEO drafts that add new facts, or touch health, safety, money or product pages, wait for your fact check (**Approve all** in the Inbox). AEO applies its technical fixes on its own.

## Run locally

Node 24. No production package installation or database server is needed.

```sh
npm run check
npm run demo
```

Open the loopback address in the console and use the randomly generated **local** key. The demo has synthetic data and no GitHub writes. `npm start` instead exercises the real GitHub **read** path with an ephemeral SQLite database and no production credentials. Add `-- --rehearse-actions` (with a read token in the environment) to walk through the decision and action drawers on real data: the actions token is a dummy and every GitHub write is refused locally, so a confirmed request ends as *rejected*. A full sync makes about 55 GitHub API reads with a read token (about 40 without), close to the public 60/hour limit on its own; set a read-only `GITHUB_READ_TOKEN` in the shell environment for local runs. Stop the process to discard the local state. Demo files are excluded from the Pages output. Never expose the local preview server.

### Rehearsal and regression checks

```sh
npm run check
python3 -B test/guard_python.py
npm --prefix qa ci
npm --prefix qa run runtime
npm --prefix qa run reads
cd qa
npx playwright install chromium
npm run browser
```

The optional QA tools are isolated in `qa/` so normal builds do not download Playwright or a Workers runtime. Browser tests also accept the path of a local Chromium executable in `CHROMIUM`. The runtime test bundles the actual Pages handler and, in workerd with D1, syncs an engine, the conflict radar and the Inbox against a synthetic GitHub, then runs a 10-way claim and 5-way begin race. Workers reject the `error` fetch redirect mode unless a compatibility flag is set, so all server-side fetches use `manual` and refuse any 3xx; a unit test keeps it that way. Browser QA drives the demo at 1440, 768, 390 and 320 px and checks sign-in, the Inbox, filters, decisions, holds, theme, navigation and sign-out. No production credentials, messages, paid model calls, index submissions or live writes are used.

## Operations and privacy

- This repository contains **code, not private analytics snapshots**. The public shell does not fetch reports before authentication. Logged-in data is private/no-store. Use an extra Cloudflare Access policy where possible. If Access also protects runner routes, provision service authentication independently; never weaken the owner policy. Owner sessions are signed (HMAC-SHA-256 with a key derived from `WCC_ADMIN_KEY`) in a Secure, HttpOnly, SameSite=Strict cookie that lasts 90 days and renews daily while used, so each device signs in once. Sign out revokes that session in D1 and clears the browser's cached sources; rotating the admin key and redeploying signs out every device. While D1 is unreachable a signed-out cookie copied elsewhere could still view (never change) data until D1 returns.
- Runner keys alone are monitor-only. Leave **WCC_ENROLLMENT** empty until per-site, per-scope guards have passed staging. Bind **WCC_RUNNER_KEYS** only after reviewing [the protocol](docs/coordination.md). Keep preview builds isolated from production credentials, databases and callbacks. Restrict changes to main, review dependencies and deploy from trusted commits. No stakeholder should paste credentials into notes.
- D1 holds selected snapshots, short-lived sessions, gates, decisions, durable operation identities, recovery records and audit data. History older than 180 days is pruned on sign-in, at most 5,000 events at a time; active work, operation identities and decisions aren't silently deleted. Protect exports and monitor D1 size. Use D1 restore points before future migrations. Do not restore an old reservation database while any runner can write.
- Rollback: stop all participating writers, resolve ambiguous effects against the actual destination, then roll back the Pages deployment to a compatible commit. Removing a binding locks the API; it does not stop independent jobs. Do not use database deletion as a rollback.
- References: [Pages bindings](https://developers.cloudflare.com/pages/functions/bindings/), [Pages Functions routing](https://developers.cloudflare.com/pages/functions/routing/), [D1 batch semantics](https://developers.cloudflare.com/d1/worker-api/d1-database/), [GitHub workflow controls](https://docs.github.com/en/rest/actions/workflows), [GitHub workflow runs](https://docs.github.com/en/rest/actions/workflow-runs).
