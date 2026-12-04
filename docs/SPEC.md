# Handoff — Spec

## 1. Goal

A web kanban where:
- **Requesters** (non-technical) describe a task in as much detail as they like,
  then press **Start** (or drag it to In progress) to hand it to a coding agent.
- The agent works on the project's repo on the VPS. If it needs input, the question
  appears on the card and the requester answers there. The agent continues from where it stopped.
- The result is a branch + PR and, when the project supports it, a **preview URL**
  the requester can click to check the work.
- **Devs** (me) use the same board with more control: agent/model choice, plan mode,
  diffs, raw logs, usage, and a command to continue the session in a terminal.

Runs on my own subscription, for my own projects. Single deployment, small number of users.

## 2. Roles

| Role | Can |
|---|---|
| `requester` | Create/edit tasks, start/cancel, answer questions, approve/reject preview, comment |
| `dev` | Everything above + project settings, per-task agent overrides, plan mode, raw logs, diff, retry, user management |

A user can be a member of several projects. Role is per user (global), membership per project.

## 3. Task lifecycle

```
backlog ──start──▶ queued ──picked──▶ running ──ask_user──▶ needs_input
   ▲                                    │  ▲                    │
   │                                    │  └──────answer────────┘ (re-queued as a resume)
   │                                    ├──finished──▶ review ──approve──▶ done
   │                                    ├──plan ready──▶ plan_review ──approve──▶ queued
   │                                    └──error/cancel──▶ failed
   └──────────────── reopen / request changes (from review, failed) ─────────
```

Board columns: **Backlog · In progress (queued + running) · Needs input (needs_input + plan_review) · Review · Done**.
`failed` shows in In progress with a red badge and a Retry button.

In the UI the columns are named in plain language: **To do · In progress · Needs you · Ready to check · Done**
(all requester-facing wording lives in `apps/web/src/lib/copy.ts`).

Decisions made while building:
- **Request changes with a note continues right away.** From `review` or `plan_review`, feedback text sends
  the task to `queued` and resumes the same agent session with that text (the note is also saved as a
  comment). Without a note it parks the task in the backlog, as in the diagram.
- **Approving a plan** switches the task to build mode and resumes the same session.
- **Retry** resumes the last session if there is one, otherwise starts fresh.
- **Dragging a card** is only another way to trigger an event: To do → In progress = start,
  Ready to check → Done = approve, back to To do = request changes / reopen. Moves only the agent can
  cause are refused with a plain message.
- A task is `failed` with reason `cancelled` when a person stops it.
- At startup, tasks that claim to be `running` are failed with "The server restarted while the agent was
  working" (nothing can be running yet); Retry continues their session.

The state machine lives in `packages/shared/src/taskMachine.ts` as a pure function:
`transition(task, event) -> { status, sideEffects[] } | Error`.

## 4. Architecture

```
apps/web (React)  ──HTTP/SSE──▶  apps/server (Hono)
                                   ├─ REST API + auth
                                   ├─ SSE hub (per-task + per-board channels)
                                   ├─ MCP endpoint  /mcp/:runToken   (Streamable HTTP)
                                   ├─ pg-boss worker  ──▶ Runner
                                   │                        ├─ WorktreeManager (git)
                                   │                        └─ AgentAdapter (claude | codex)
                                   │                               └─ spawns CLI child process
                                   └─ Postgres
```

Single Node process is fine for v1 (API + worker together). Keep the worker code
separable so it can run as its own process later.

### 4.1 Runner

For each job `{ taskId, kind: 'start' | 'resume', message? }`:
1. Load task + project + latest run.
2. Ensure the worktree: `git -C <repo> worktree add <worktreesRoot>/<projectSlug>/<taskId> -b handoff/<taskId>-<slug> <defaultBranch>`
   (reuse if it exists).
3. Create a `runs` row with a fresh random `runToken`, write a temp MCP config pointing at
   `http://127.0.0.1:<port>/mcp/<runToken>`.
   Then, if the project has a `setupCommand` and this worktree has not been set up yet, run it with
   `bash -e` in the worktree (agent env plus `HANDOFF_REPO_PATH`, 20 min limit, stopped by cancel).
   It is shown in the run log as a "Project setup" tool call. Success writes a marker in the worktree's
   git dir, so it runs once per copy; failure fails the task with a plain message and no agent starts.
   The default is suggested from the repo (Laravel: `.env` from the project checkout or `.env.example`,
   `composer install`, `key:generate`, plus the Node install and `run build` when there is a build script; Node: the lockfile's install).
4. Call `adapter.start(...)` or `adapter.resume(sessionId, message)` with cwd = worktree.
5. Stream events → normalize → insert `run_events` → publish on SSE.
6. On exit, decide the next status:
   - an `ask_user` call happened during this run → `needs_input`
   - plan mode and a plan was produced → `plan_review`
   - exit 0 and a successful result → deliver (below), → `review`
   - non-zero / killed / exit 0 without a successful result → `failed`

   Delivery (`runner/delivery.ts`), done by the runner with the server's own git/gh credentials:
   commit anything the agent left uncommitted, and if the branch is ahead of the default branch push it
   to `origin` (only ever a `handoff/*` branch), open or reuse a PR with `gh`, and build the preview URL
   from the project pattern (`{branch}` host-safe, `{taskId}`). No remote, no `gh`, or a failed push
   never fail the task: it still goes to `review`, with a plain-language note where useful.
7. Global concurrency limit (`MAX_CONCURRENT_RUNS`, default 2) via pg-boss team size.
   Priority field on tasks maps to pg-boss priority.

Cancel = SIGTERM to the child, then SIGKILL after 10s; status → `failed` with reason `cancelled`.

Approving reviewed work (`review` → `done`) has the side effect `remove_worktree`: the runner deletes the
task's worktree folder (installed packages and all) with `git worktree remove --force`; the `handoff/*`
branch stays, so nothing committed is lost. At startup the server also removes worktrees left behind by
`done` tasks.

### 4.2 AgentAdapter interface

```ts
interface AgentAdapter {
  id: 'claude' | 'codex';
  start(opts: RunOptions): AgentProcess;
  resume(sessionId: string, message: string, opts: RunOptions): AgentProcess;
}
interface RunOptions {
  cwd: string; prompt: string; model?: string; effort?: string;
  mode: 'build' | 'plan'; mcpConfigPath: string; env: Record<string,string>;
  allowedCommands?: string[];   // project setting, e.g. ['pnpm', 'npm test']
  readDirs?: string[];          // extra readable folders, e.g. the task's attachments
}
interface AgentProcess {
  events: AsyncIterable<AgentEvent>;   // normalized
  sessionId: Promise<string>;
  kill(): void;
  exit: Promise<{ code: number | null }>;
}
type AgentEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'text'; text: string }                  // assistant prose
  | { type: 'tool_use'; name: string; input: unknown }
  | { type: 'tool_result'; name: string; ok: boolean; summary: string }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number; costUsd?: number }
  | { type: 'result'; ok: boolean; text?: string }
  | { type: 'error'; message: string };
```

**Claude adapter** (flags verified against `claude --help`, v2.1.332, 2026-11-26; re-verify after CLI upgrades):
- start: `claude -p --output-format stream-json --verbose --mcp-config <path> --strict-mcp-config
  --permission-mode <mode> --permission-prompts none --allowedTools <list> [--model <m>] [--effort <level>]`
  - The prompt is written to the child's **stdin**, not passed as an argument: no length limit, and a
    prompt that starts with `-` cannot be read as a flag. stdin is always closed explicitly (left open,
    the CLI waits 3s for input).
  - build mode: `acceptEdits` plus an explicit `--allowedTools` list (Edit, Write, Read, Glob, Grep,
    Bash limited to project commands, `mcp__handoff__*`)
  - plan mode: `--permission-mode dontAsk` with a read-only allow-list (Read, Glob, Grep, read-only git,
    `mcp__handoff__*`). **Not** `--permission-mode plan`: tested, it also blocks the MCP tools, so a
    planning agent could neither ask a question nor report progress. With `dontAsk`, edits and other
    commands are refused (verified).
  - `--add-dir <dir>` for `RunOptions.readDirs`.
  - `--permission-mode` choices in this version: `acceptEdits`, `auto`, `bypassPermissions`, `manual`,
    `dontAsk`, `plan`. We only use `acceptEdits` and `plan`.
  - `--strict-mcp-config`: the run sees only the Handoff MCP server, not whatever is configured for
    the unix user.
  - `--permission-prompts none`: nobody answers prompts in a headless run, so anything outside
    `--allowedTools` is denied immediately instead of hanging.
  - `--effort` choices: `low`, `medium`, `high`, `xhigh`, `max` (maps to `RunOptions.effort`).
  - `--allowedTools` takes a comma- or space-separated list, with patterns like `Bash(git *)`.
- resume: same flags plus `--resume <sessionId>` and the answer as the prompt.
- Available but not used yet: `--session-id <uuid>` (pre-assign the session id instead of reading it
  from `system/init`), `--setting-sources` (limit which user/project/local settings, and therefore
  hooks and plugins, a run loads — decide in M1 once we see what a run picks up on the VPS user).
- Parse stdout line by line as JSON; map `system/init` → session, `assistant` content blocks → text/tool_use,
  `user` tool_result blocks → tool_result, final `result` → usage + result.
  - A `tool_result` block carries only `tool_use_id`, so the parser is stateful (one per run) and
    remembers id → tool name from earlier `tool_use` blocks.
  - Skipped: `system/hook_*`, `system/thinking_tokens`, `rate_limit_event`, `thinking` blocks, and any
    type the parser does not know. A non-JSON line becomes an `error` event.
  - `usage.inputTokens` = `input_tokens` + cache creation + cache read; `costUsd` = `total_cost_usd`.
  - The build-mode allow-list is file tools + `git status/diff/log/show/add/commit` + `mcp__handoff__*`,
    plus the project's `allowed_commands` (each `c` becomes `Bash(c)` and `Bash(c *)`).
    The agent never gets `git push`; the runner pushes.
  - `--setting-sources project`: a run loads only the project's own Claude settings, never the server
    user's hooks, plugins or permission rules. Tested with the real CLI: login still works, no user
    hooks fire, far fewer plugins and skills load, and the run costs about half. Permission behaviour
    is the same either way; in particular the CLI itself allows shell writes inside the work folder
    under `acceptEdits`, which is why a compound command such as `printf … > file && git add …` passes
    while `node -e …` is refused.

**Codex adapter** (flags verified against `codex exec --help`, codex-cli 0.146.0):
- start: `codex exec --json -c <overrides> [-m <model>] -` (prompt on stdin)
- resume: `codex exec resume --json -c <overrides> [-m <model>] <sessionId> -`
- `resume` accepts fewer flags than `exec` (no `-s`, `-C`, `--add-dir`), so both use `-c` overrides:
  `sandbox_mode="workspace-write"` (plan: `"read-only"`),
  `sandbox_workspace_write.writable_roots=[<the main repo's .git folder>]` (a worktree keeps its git
  data there; without it the agent cannot commit), `sandbox_workspace_write.network_access=false`
  (so commands cannot push or deploy), `mcp_servers.handoff.url="..."`, `model_reasoning_effort`.
- Codex has no per-command allow-list in exec mode; the sandbox is what confines it, so a project's
  `allowed_commands` do not apply to Codex runs.
- Events: `thread.started` → session, `item.*` (`agent_message`, `command_execution`, `file_change`,
  `mcp_tool_call`) → text/tool_use/tool_result, `turn.completed` → usage + result, `turn.failed` →
  failed result, `error` → error.
- **Not yet verified with a successful run**: the Codex login on the dev machine had expired. The
  parser is tested against one real recording (the failed run) and a fixture written from the documented
  format (`fixtures/success-documented.jsonl`). After `codex login`, record a real run, replace that
  fixture, and run one task end to end.

### 4.3 MCP tools (served by apps/server at `/mcp/:runToken`)

The token identifies the run → task. Tools:

- `ask_user(question: string, options?: string[])`
  Stores a `questions` row, flags the run as `asked`. Returns immediately with:
  *"Question sent to the user. Stop working now and end your turn; you will be resumed with their answer."*
  The runner sees the flag on exit → `needs_input`. The answer becomes the `--resume` prompt.
- `report_progress(summary: string)`
  Plain-language progress line shown to requesters (they never see raw logs).
- `get_task()` — returns title, description, acceptance criteria, attachments, prior Q&A, comments.

Non-blocking `ask_user` is deliberate: no long-held connections, survives server restarts.

Implementation notes:
- The endpoint is a small hand-written JSON-RPC handler (`apps/server/src/mcp/`): `initialize`, `ping`,
  `tools/list`, `tools/call`, notifications; no sessions, no server-initiated stream (GET is 405).
  Verified with the real Claude CLI.
- The token only works while its run is `running`. Requests carrying `x-forwarded-for` or
  `cf-connecting-ip` are refused, so the endpoint stays local even behind a tunnel.
- `report_progress` lines are stored in `progress_updates`; the newest is also on the task
  (`latest_progress`) for the card.
- The agent is resumed once **every** open question of the task is answered, with the questions of the
  latest round and their answers as the message. An answer given while the agent is still running is kept
  and used when that run ends.

### 4.4 Prompt template

Built in `apps/server/src/runner/prompt.ts`. Contains: the project's agent instructions
(from project settings), task title/description/acceptance criteria, prior Q&A, and the rules:
work only in this directory, commit with clear messages, call `report_progress` at milestones,
call `ask_user` instead of guessing when requirements are ambiguous, never deploy.
Also: comments and attachments; the final message must be a short plain-language summary for a
non-technical reader (it is what the requester sees when checking the work); plan runs get planning-only
rules and must end with the plan as a short numbered list.

## 5. Data model (Drizzle)

Ids: tasks use a short integer id (branches read `handoff/42-fix-login`); everything else is a uuid.

- `users` id, email, name, role (`requester|dev`), password_hash, telegram_chat_id, created_at
- `sessions` (auth)
- `projects` id, slug, name, repo_path, default_branch, worktrees_root, default_agent,
  default_model, agent_instructions (text), allowed_commands (jsonb list), preview_url_pattern (e.g. `https://{branch}.preview.example.com`), created_at
- `project_members` project_id, user_id
- `tasks` id, project_id, created_by, title, description (markdown), acceptance_criteria,
  status, priority, position (for ordering in a column), agent_override, model_override,
  mode (`build|plan`), branch, pr_url, preview_url, latest_progress, created_at, updated_at
- `attachments` id, task_id, path, name, mime, size, created_at
- `runs` id, task_id, kind (`start|resume`), agent, session_id, run_token, status,
  asked (bool), exit_code, started_at, finished_at, input_tokens, output_tokens, cost_usd,
  summary (the agent's final message: what it did, or the plan)
- `progress_updates` id, task_id, run_id, summary, created_at
- `run_events` id, run_id, seq, type, payload jsonb, created_at
- `questions` id, task_id, run_id, question, options jsonb, answer, answered_by, answered_at
- `comments` id, task_id, user_id, body, created_at
- `task_events` audit log of status transitions: event, from/to status, actor (null = runner), detail
  (failure reason, delivery notes)

## 6. API (REST, JSON, zod-validated)

- `POST /auth/login`, `POST /auth/logout`, `GET /me`
- `GET /projects`, `POST /projects` (dev), `PATCH /projects/:id` (dev)
- `GET /projects/:id/tasks`, `POST /projects/:id/tasks`
- `GET /tasks/:id`, `PATCH /tasks/:id`, `POST /tasks/:id/move` (column + position)
- `POST /tasks/:id/start`, `/cancel`, `/retry`, `/approve`, `/request-changes`
- `POST /questions/:id/answer`
- `POST /tasks/:id/comments`, `POST /tasks/:id/attachments`
- `GET /tasks/:id/runs`, `GET /runs/:id/events` (dev)
- `GET /stream/board/:projectId`, `GET /stream/task/:taskId` (SSE)
- `GET /stream?projectId=&taskId=` (SSE): both in one connection. **The web app uses this one**:
  browsers allow about six connections per site over HTTP/1.1 and every open stream holds one.

Added while building:
- Everything above is served under **`/api`**; the MCP endpoint is at `/mcp/:runToken`; in production
  the same server also serves the built web app (`apps/web/dist`), so there is one origin.
- `POST /tasks/:id/request-changes` takes an optional `{ message }`.
- `GET /tasks/:id` also returns progress lines, attachments, the latest agent summary, the failure
  reason, delivery notes, and (devs) the worktree path.
- `GET /tasks/:id/diff` (dev), `GET /attachments/:id`, `DELETE /attachments/:id`
- `GET /users`, `POST /users`, `PATCH /users/:id`, `GET|PUT /projects/:id/members` (dev)
- Errors always look like `{ error: { code, message, details? } }`; `message` is plain language.
  For input errors `details` is `[{ path, message }]`, one entry per wrong field, and `message` is those
  messages joined, so the form shows each problem on its own field and never a generic "some fields
  are invalid".
- **Adding a project asks one thing: where the code is.** `POST /projects { source }` takes a folder on
  the server or a Git link (https / ssh; copied into `REPOS_ROOT`). The server checks the repository and
  fills in whatever was not sent: name (from the folder), short name (unique, from the name), main
  branch (the remote's default, else the checked-out branch), work folder (`WORKTREES_ROOT`) and
  allowed commands (from lockfiles and manifests: pnpm / npm / yarn / bun, composer, php artisan,
  python + pytest, cargo, go, bundle, make). `POST /projects/inspect` previews this without creating
  anything; `GET /projects/suggestions` lists repositories under `REPOS_ROOT` that are not projects yet,
  for one-click setup. The same checks run when a project's repository or branch is edited.
- Requesters only see projects they are a member of (404 otherwise); devs see all.
- Sessions are an http-only cookie; cross-site form posts are refused (CSRF).
- Login is rate limited per account: eight wrong passwords in fifteen minutes, then 429 until they age out.
- A Git link that is already a project (same host/owner/repo, however the link is written) is refused
  rather than copied a second time.
- Attachments: up to 10 MB; only png/jpeg/gif/webp are shown inline, everything else is download-only.

## 7. UI

Look and feel (decided 2026-11-26, after the first version was judged too plain): a polished SaaS
product. Sidebar with projects and the logged-in person; header with a "N tasks need you" count, search
and New task; cards with status pills and icons; tasks open in a slide-over panel whose top card says
what is happening and offers the one next step; one chronological Activity feed (who did what, agent
updates, answers, notes); centred dialogs, toasts, loading skeletons, empty states that say what to do.
Inter, neutral surfaces, indigo accent; amber means "waiting on you" and is used for nothing else.

- **Board**: columns from §3, drag & drop, cards show title, status badge, latest progress line,
  "needs your answer" highlight.
- **Task drawer**: description editor (markdown), acceptance criteria, attachments, big Start button,
  Q&A thread with answer box (buttons if `options` provided), progress timeline,
  preview link + Approve / Request changes.
- **Dev extras** (role = dev): agent/model/mode selectors, raw event log, diff view
  (`git diff <default>...<branch>` from the worktree), usage per run,
  copyable `cd <worktree> && claude --resume <sessionId>`.
- Mobile-friendly: requesters and I will mostly use it from a phone.

## 8. Security

- Run the server and agents as a dedicated unix user with access only to repos + worktrees.
- No production credentials in the agent environment. Pass a minimal env to the child process.
- MCP endpoint bound to 127.0.0.1 and authenticated by the unguessable run token.
- Public access via Cloudflare Tunnel or Tailscale; app has its own auth regardless.

## 9. Notifications (M7)

Telegram bot: message on → needs_input, plan_review, review, failed. Deep link to the task.

## 10. Milestones

Status (2026-11-26): M0 to M5, M7 and M8 are built and verified end to end with the real Claude CLI.
M6 (Codex) is built but its success path is unverified (see §4.2). M9: the deploy files and instructions
exist in `deploy/`; the deployment itself has not been done.

- **M0 Scaffold**: pnpm monorepo, apps/server, apps/web, packages/shared, TS config, lint, Vitest,
  Docker Compose for Postgres in dev, Drizzle setup with the schema from §5, `.env.example`.
  Fill in the Commands section of CLAUDE.md.
- **M1 Runner spike (no UI)**: Claude adapter + WorktreeManager + a CLI script
  `pnpm runner:try --repo <path> --prompt "..."` that runs a task end to end in a worktree and prints
  normalized events. Unit-test the stream-json parser with recorded fixtures.
- **M2 API + queue**: auth, projects, tasks CRUD, state machine, pg-boss jobs wired to the runner,
  runs/run_events persisted, SSE.
- **M3 Board UI**: board, drag & drop, task drawer, live progress via SSE.
- **M4 Questions loop**: MCP endpoint with `ask_user` / `report_progress` / `get_task`,
  needs_input → answer → resume.
- **M5 Roles**: requester vs dev views, project membership.
- **M6 Codex adapter**.
- **M7 Delivery**: push branch, PR via `gh`, preview URL from pattern, approve/request changes,
  Telegram notifications.
- **M8 Plan mode**: plan → plan_review → approve → build.
- **M9 Deploy to VPS**: systemd or Dokploy, dedicated user, tunnel.
