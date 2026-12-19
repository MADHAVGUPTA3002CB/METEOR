# Command Center — Plan (Mac, v1)

A Mac app where you set goals, Claude Code agents do the work in parallel on your
local repos, and you only make the business decisions.

Design prototype: https://claude.ai/artifact/9X75aRVon4oVUjk7wCGvnP
(Today = one decision in focus + briefing; Projects = expandable list; one "Ask Claude" bar.)

## Key choices

| Area | Choice | Why |
|---|---|---|
| App | Electron + React + TypeScript (Vite) | Reuses the prototype design; native Mac touches available |
| Agent engine | **Claude Code CLI, run non-interactively** (`claude -p`) | Uses your claude.ai plan login. Same tools as Claude Code. Works on local Bitbucket clones. |
| Storage | SQLite (local) | Projects, tasks, decisions, session IDs |
| Isolation | One git worktree + branch per task | Parallel agents never touch the same files |
| Engine layer | `engine/` module behind one interface | Swap later to Agent SDK + API key, or company access, without touching the UI |

Confirmed on this Mac (2026-12-19): `claude -p ... --output-format stream-json --verbose`
streams `system/init`, `assistant`, `rate_limit_event`, `result` (with `session_id`),
and runs on the plan login (`apiKeySource: none`).

## How an agent runs

The app starts one `claude` process per task:

```
claude -p "<task>"
  --output-format stream-json --verbose     # live events for the UI
  --resume <session_id>                     # when continuing a task
  --append-system-prompt-file rules.md      # what counts as a business decision
  --mcp-config cc-mcp.json                  # our tools: request_decision, report_progress
  --permission-mode acceptEdits             # edits inside the worktree are fine
  (cwd = the task's worktree)
```

Do NOT use `--bare`: bare mode ignores the claude.ai login.
Note: without `--bare`, a repo's own `.claude/settings.json` hooks and `.mcp.json` run.
Fine for your own repos; be careful with repos you don't trust.

## How a decision works (pause = end turn, resume later)

1. The agent calls `request_decision {question, context, options[{label, tradeoff}], recommended, unblocks}`
   on our local MCP server.
2. The server saves it to SQLite and tells the agent: "Decision recorded. Stop here and summarize."
   The agent ends its turn; the process exits. The task shows "Waiting on you".
3. The card appears in Today, plus a Mac notification and the menu-bar count.
4. You confirm. The app runs `claude -p "Decision: <choice>. Continue." --resume <session_id>`.

Why this shape: nothing has to stay running while you think, it survives app restarts
and laptop sleep, and a waiting agent uses none of your plan.

`report_progress {status, percent, note}` keeps Projects current.

## Safety for office repos

- Allowed without asking: read, edit, build and test inside the task's worktree.
- Denied by settings: `git push`, branch deletion, anything outside the worktree.
- Shipping is a business decision: the agent asks via `request_decision`; on approval
  **the app** runs the push (never to main).

## Plan limits

- Show `rate_limit_event` / usage-limit retry events as "Paused: plan limit, resets at …".
- Setting: max agents at once (Pro: default 1, up to 2).

## Data model

- Project: id, name, color, repo path, goal
- Task: id, project, title, status, session_id, worktree, branch
- Decision: id, task, session_id, question, options, recommended, unblocks, status, choice, decided_at
- Event: task, raw stream-json line (for the activity log and debugging)

## Phases

| Phase | Result | Estimate |
|---|---|---|
| 0. Setup | Node installed, Electron/Vite/React/TS project, SQLite, folder layout | ½ day |
| 1. UI shell | Prototype screens with sample data; menu bar, notifications | 2–3 days |
| 2. First real agent | Pick a repo, type a task → worktree + `claude -p` → live progress | 3–4 days |
| 3. Decisions | MCP server with `request_decision` / `report_progress`; pause → card → resume | 3 days |
| 4. Parallel + reliable | Several agents, concurrency cap, plan-limit display, keep-awake, restart recovery | 3 days |
| 5. Polish | Daily briefing, push-on-approval, scheduled tasks, Bitbucket PR flow | ongoing |

## Decided

- Plan: **claude.ai Pro**. Default 1 agent at a time, setting allows 2. Pro limits are tight,
  so the plan-limit display (Phase 4) matters; Max would allow more parallel agents.
- Machines: built and tested on the **personal Mac** with any local repo. The office repos live
  on the **office laptop**; the app gets installed there later, after checking Juspay's policy
  on sending code to Claude.
- Node.js 26.15.1 LTS installed in ~/.local/node (PATH set in ~/.zprofile).

## Status (2026-12-19)

- Phase 0 done: Electron 45 + electron-vite + React 19 + TypeScript, SQLite (schema v2).
- Phase 1 done: Today (one decision in focus, confirm step, briefing, in motion, recently finished),
  Projects (segmented progress, expandable tasks, activity log, Stop / Resume / Open folder),
  New project (pick a folder), the "describe a task" bar, sample data, menu-bar count, dock badge,
  notifications for new decisions.
- Phase 2 + 3 done and tested end to end with a real agent: worktree per task, `claude -p` on the
  plan login, `request_decision` / `report_progress` via a local MCP server (`src/main/mcp/server.ts`),
  pause, answer, resume, finish. Main branch untouched; work committed on `cc/...` branch.
- Added (2026-12-19): Settings screen; Claude account status and "Sign in to Claude" (runs Claude Code's
  own `claude auth login` in Terminal; the app never sees the password); connection choice: your Claude
  sign-in (personal use) or an Anthropic API key (encrypted with safeStorage; for sharing the app);
  "Pick up existing work" lists past Claude Code sessions via the Agent SDK's `listSessions()` and adds
  them as resumable tasks in their own folder; app icon; packaged as /Applications/Command Center.app
  (ad-hoc signed, personal use), tested end to end with a real agent.
- Phase 4 partly done: agents-at-once setting (default 1), queue, keep-awake while agents run,
  plan-limit notes, recovery after quit. Not yet tested: Stop, Resume after quit, plan-limit pause.

## How to run

- `npm run dev` — run the app with live reload.
- `npm run package` — build dist/mac-arm64/Command Center.app. Both share data in ~/Library/Application Support/command-center.
- `CC_SNAPSHOT=<folder> npx electron .` — after `npm run build`: screenshots of each screen with sample data.
- `CC_AUTOTEST_REPO=<repo> CC_AUTOTEST_PROMPT='…' npx electron .` — after `npm run build`: one real
  agent task end to end, answering decisions with the recommended option (uses plan usage).

## Not built yet

- Push on approval (agents can't push; the app should push the branch after you approve).
- A Claude-written daily briefing (today's briefing is computed from task states).
- Developer ID signing and notarization (needed before giving the app to other people).
- A shared build that offers only the API-key connection (see "Sharing" below).

## Agents at once

Not a setting: it follows the plan (Pro: 1, Team/Enterprise: 2, Max or API key: 3). Extra tasks queue.

## Sharing with other people

Anthropic does not allow third-party products to offer claude.ai login (or its rate limits) without
approval, and `claude -p` counts as the Agent SDK. So a copy given to others must connect with
their own Anthropic API key (or their company's Claude access), not their claude.ai sign-in.
Plan: a "shared" build flag that hides the claude.ai option, plus signing and notarization.

## To verify later

- Phase 3: exact `--mcp-config` format and how long-running MCP calls behave.

---

# Next plan (2026-12-19): from task runner to "senior engineer in a box"

Aim: a beginner engineer gets senior-quality results, Claude is the central brain, and the
self-hosted models do the volume work at full potential.

## Ground rules
- Claude runs only through the official Claude Code CLI on the person's own sign-in. Never through
  OpenCode or any other tool using a claude.ai login: OpenCode removed that in v1.3.0 (March 2026)
  and Anthropic does not support it.
- OpenCode is used only to drive the self-hosted models (OpenAI-compatible endpoints).
- Office code never leaves the laptop except to Claude (if policy allows) and the company's own
  self-hosted models. Nothing is pushed without approval.

## Phase 5: Repo context (Claude understands the repo before touching it)
- Repo profile per project: languages, frameworks, build/test/lint/run commands, folder map,
  entry points, conventions. Built on add, refreshed on new commits. Stored in Command Center's data
  (not written into office repos), given to every agent.
- Repo map: file tree + symbol outline (functions, classes, exports) ranked by importance.
- MCP tools for agents: repo_map, find_symbol, related_files, recent_changes (git log/blame),
  run_checks (detected build/test/lint), project_notes.
- Decision memory: past decisions for the project ("we use Postgres") fed to new tasks.

Status 2026-12-19: Phase 5 built. Background indexer (own process; Hyperswitch, 5,045 files, in
under a second): profile (languages, frameworks, build/test/lint commands, guides like CLAUDE.md /
AGENTS.md / ARCHITECTURE.md, README), folder sizes, symbols per file (TS/JS, Python, Go, Rust,
Haskell, PureScript, Java, Kotlin, Scala, Ruby, PHP, C#, Swift, Elixir, Dart), import graph,
ranking (imported-by + change frequency; tests ranked down). Each task gets a briefing (rules +
project + repo overview + earlier decisions) and repo tools: repo_map, find_symbol, related_files
(imports, imported by, co-changed files), recent_changes. Agents may run the project's own build
tools (cargo, cabal, stack, spago, go, gradle, mvn, pytest, uv, poetry, bundle, mix…). Index is
rebuilt when HEAD moves. Projects screen shows what agents know, with "Read again".

## Phase 6: Senior-engineer guardrails
- Plan first: each task opens with a plan card (approach, files, risks, test plan) to approve.
  Small tasks can skip it.
- Checklists by change type: API change (backward compatibility), DB (migration + rollback),
  payments (idempotency, retries, no secrets/PII in logs), security, performance.
- Verification gate: build, tests, lint must pass before "done", with the evidence shown.
- Independent review of the final diff by a fresh reviewer, with findings and severity.
- Explainer: what changed, why, risks, how to test; ready-to-use PR description.
- Risk level per task so you know how closely to look. Diff view inside the app.

Status 2026-12-19: Phase 6 built and tested end to end with a real agent on a money change:
plan card (approved) → build → handover → Command Center ran npm test itself → second review in a
fresh, read-only session (approved, 1 should-fix, 2 nits) → done. Rules: small + low-risk plans
without sensitive areas go ahead on their own; the higher of plan and handover risk counts, and
payments/database/security changes are always reviewed; one automatic fix round for failing
checks, two in total; check installs never write lockfiles. Not yet exercised for real: the
fix-after-failed-checks and fix-after-must-fix paths.

Status 2026-12-19: UI and UX redesign shipped, matching the approved prototype. Sidebar with
Inbox, Active work, projects, agent status and account; a page per task with the routine bar
(plan, build, checks, review, ship), Handover / Changes / live Activity; ⌘K Jump to, ⌘N New task;
Settings in sections (Account, Your AI models, How agents work, Data); first-run setup; dark
mode follows macOS. New setting: ask for every plan. Finished tasks can be sent back with
"Ask for changes". Shipping arrived in Phase 8.

## Phase 7: Claude as brain, self-hosted models as workers
- Model registry in Settings: name, endpoint (OpenAI-compatible), key, context size, strengths.
- Small jobs: MCP tool `delegate(model, job, files)`: Claude hands a bounded job (write tests for
  X, summarise module Y, draft docs, mechanical refactor) to a self-hosted model and reviews the
  result before using it.
- Big jobs: OpenCode worker engine: Claude writes a spec, Command Center runs OpenCode with a
  self-hosted model in its own worktree, then Claude reviews the diff and checks before merging
  it into the task branch.
- Cheap indexing: self-hosted models write module notes for the repo context (Phase 5).
- Routing: Claude decides; the app shows which model did what.

Status 2026-12-19: "Your AI models" built (small-jobs path). Settings → Your AI models takes any
OpenAI-compatible server (address, optional key, stored encrypted). Servers are checked at start and
every 5 minutes; agents get a delegate_to_model tool only while at least one model is reachable. Keys
stay in the app; the per-task tool server reaches the app over a private local socket. Tested end to
end with a stand-in server: Claude delegated, reviewed, committed. Not yet: OpenCode worker engine for
big jobs; testing against the real office server (needs the office network).

## Phase 9: Extensions (optional add-ons a user can switch on)

**Status: done (0fb65ce).** 12 official plugins in Settings › Extensions (all projects) and on each project page.
Installed with `claude plugin install`, then switched off in the person's own Claude Code; each agent run gets
`--settings '{"enabledPlugins":{...}}'`. Verified: the plugin's agent loads with the flag and not without.
Missing programs and outside services are labelled. Not yet tried: a full task with an extension on.

Command Center runs the real Claude Code, so it can offer plugins from Anthropic's official catalog
(claude-plugins-official, 316 plugins as of 2026-12-19) instead of rebuilding them. Plan: an
Extensions screen with a short curated list, off by default, switched on per project. Mechanism to
verify: install with `claude plugin install <name>@claude-plugins-official`, keep it off in the
person's own Claude Code, and enable it only for Command Center tasks through `--settings`
(enabledPlugins). Mark every extension that sends data to an outside service; for office repos
those stay off unless allowed.

Curated first list (names checked in the catalog):
- Code intelligence (local, exact definitions/usages/type errors): typescript-lsp, pyright-lsp,
  gopls-lsp, rust-analyzer-lsp, jdtls-lsp, kotlin-lsp, clangd-lsp, csharp-lsp, php-lsp, ruby-lsp,
  swift-lsp; serena (semantic code tools over language servers).
- Senior-engineer workflow: feature-dev (explore, design, build, review), code-review,
  pr-review-toolkit, code-simplifier, superpowers, mattpocock-skills (TDD, specs, review),
  claude-md-management.
- For beginners: explanatory-output-style (explains choices), learning-output-style.
- Security: security-guidance, claude-security, semgrep, sonarqube, sonatype-guide (dependencies),
  42crunch-api-security-testing (OpenAPI audits).
- Testing: playwright, chrome-devtools-mcp.
- Work tools (outside services): atlassian (Jira, Confluence; Atlassian's Rovo MCP also covers
  Bitbucket Cloud), github, gitlab, linear, sentry, datadog, grafana-mcp, pagerduty, context7
  (current library docs).
- Not in the catalog: a Haskell/PureScript language server; Command Center's own repo tools cover
  those languages for now.

## Phase 8: Shipping

**Status: done (0fb65ce).** Finished `cc/` tasks appear in the Inbox as "Ready to ship" and have Ship it on the task page.
Pushes with the person's own git login, then opens the PR via API (Bitbucket Cloud/Server, GitLab with a token from
Settings › Shipping, encrypted; GitHub via `gh`), else opens the host's new-PR page with the description on the clipboard.
Refuses non-`cc/` branches and uncommitted changes; never merges. Tested against a local Bitbucket Server stub.
- Push on approval and open a Bitbucket PR with the generated description.
