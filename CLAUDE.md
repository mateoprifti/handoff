# Handoff

A self-hosted kanban where people write tasks and hand them off to coding agents
(Claude Code, later Codex) running on a VPS. Agents work in isolated git worktrees,
ask questions on the card when they need input, and finish with a branch/PR + preview.

Read `docs/SPEC.md` before making design decisions. It is the source of truth.
The build order is in `docs/SPEC.md` → "Milestones". Work one milestone at a time.

## Stack
- TypeScript everywhere, pnpm workspaces monorepo
- `apps/server`: Hono on Node 22, Drizzle ORM + Postgres, pg-boss for the job queue, SSE for live updates
- `apps/web`: React + Vite + Tailwind, dnd-kit for the board, TanStack Query
- `packages/shared`: types, zod schemas, task state machine shared by server and web
- Tests: Vitest

## Hard rules
- Agents are ALWAYS run by spawning the official CLI (`claude`, `codex`) as a child
  process. Never read, copy or reuse the CLI's OAuth credentials, and never call the
  Anthropic API directly with a subscription token. This keeps it within subscription terms.
- Every agent run happens in its own git worktree on its own branch. Never let a run
  touch the main checkout or another task's worktree.
- The runner never deploys, never pushes to the default branch, never touches production
  credentials. Merging is a human action.
- All agent CLI specifics (flags, event parsing) live behind the `AgentAdapter` interface
  in `apps/server/src/runner/adapters/`. Nothing else in the codebase knows CLI flags.
- Task status changes go through the state machine in `packages/shared`. No ad-hoc
  `UPDATE tasks SET status = ...`.

## Conventions
- Small, focused modules; no classes unless they hold state (adapters, runner).
- zod-validate every API input. Return typed errors, not thrown strings.
- DB changes only via Drizzle migrations.
- Keep requester-facing text plain language; technical detail is for the dev view.

## Commands
First time: `cp .env.example .env && pnpm install && pnpm db:up && pnpm db:migrate`, then
`pnpm user:create --email you@example.com --name "You" --role dev` (asks for a password).

- `pnpm dev` — server (http://127.0.0.1:3000) + web (http://localhost:5173, proxies `/api` to the server)
- `pnpm test` — Vitest in every workspace. **Server tests need the dev Postgres (`pnpm db:up`)**: each
  test file creates and drops its own database. One workspace: `pnpm --filter @handoff/server test`;
  one file: `pnpm --filter @handoff/server exec vitest run src/runner/runner.test.ts`
- `pnpm typecheck` — `tsc --noEmit` in every workspace
- `pnpm lint` — ESLint over the whole repo
- `pnpm build` — production build of the web app; `pnpm start` then serves it together with the API
- `pnpm runner:try --repo <path> --prompt "..."` — run one prompt end to end in a fresh worktree and
  print the normalized events (options at the top of `apps/server/src/runner/try.ts`). Uses the real
  `claude` CLI and the subscription.
- `pnpm user:create --email ... --name ... [--role dev] [--project <slug>]` — create a user or reset one
- `pnpm db:up` / `pnpm db:down` — dev Postgres in Docker (host port 54320)
- `pnpm db:generate` — create a migration in `apps/server/drizzle/` after editing `apps/server/src/db/schema.ts`
- `pnpm db:migrate` — apply migrations
- `pnpm db:studio` — Drizzle Studio

## Where things are
- `packages/shared/src/taskMachine.ts` — the state machine; `api.ts` — request schemas
- `apps/server/src/tasks/service.ts` — `applyEvent`, the only code that changes a task's status
- `apps/server/src/runner/` — `runner.ts` (one job start to finish), `worktree.ts`, `delivery.ts`
  (push / PR / preview), `prompt.ts`, `adapters/` (the only place that knows CLI flags)
- `apps/server/src/mcp/` — the tools agents call (`ask_user`, `report_progress`, `get_task`)
- `apps/server/src/routes/` — the REST API, mounted under `/api` by `server.ts`
- `apps/web/src/lib/copy.ts` — every word a requester reads
- `deploy/` — systemd unit and VPS instructions

## Toolchain notes
- TypeScript is pinned to 6.x: typescript-eslint does not support TS 7 yet.
- `packages/shared` is consumed as TypeScript source (no build step); the server runs through `tsx`.
- Web tests use happy-dom (jsdom 31 needs a newer Node than 22.14).
- When changing an adapter, re-check the CLI's `--help` and re-record the fixtures in
  `apps/server/src/runner/adapters/*/fixtures/`.
