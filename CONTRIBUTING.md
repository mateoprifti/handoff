# Contributing

Thanks for helping. Issues and pull requests are welcome. For anything bigger than a small fix,
open an issue first so we can agree on the approach before you write the code.

## Setup

```bash
cp .env.example .env
pnpm install
pnpm db:up && pnpm db:migrate
pnpm user:create --email you@example.com --name "You" --role dev
pnpm dev
```

The server runs on http://127.0.0.1:3000, and the web app on http://localhost:5173 proxies `/api`
to it.

## Before you open a pull request

```bash
pnpm test        # server tests need Postgres from `pnpm db:up`; each test file uses its own database
pnpm typecheck
pnpm lint
```

## Rules the codebase follows

[`docs/SPEC.md`](docs/SPEC.md) is the design and the source of truth. Update it when you change
behavior.

- **Agents only run through their official CLI** (`claude`, `codex`), started as a child process.
  Never read the CLI's credentials and never call a model API directly.
- **CLI details stay inside the adapters.** Flags and event parsing live in
  `apps/server/src/runner/adapters/`, and nothing else in the codebase knows about them. When you
  change an adapter, check the CLI's `--help` again and re-record the fixtures in
  `adapters/*/fixtures/`.
- **Every run gets its own git worktree and branch.** A run must never touch the main checkout or
  another task's worktree.
- **The runner never deploys, never pushes to the default branch, and never handles production
  credentials.**
- **Task status only changes through the state machine** in `packages/shared/src/taskMachine.ts`,
  applied by `applyEvent` in `apps/server/src/tasks/service.ts`.
- **Validate every API input with zod**, and return typed errors.
- **Change the database only with Drizzle migrations**: edit `apps/server/src/db/schema.ts`, then
  run `pnpm db:generate`.
- **Requesters read plain language.** Every word they see is in `apps/web/src/lib/copy.ts`. Keep
  technical detail for the developer view.
- Keep modules small and focused, and use classes only for things that hold state.

## Toolchain notes

- TypeScript is pinned to 6.x because typescript-eslint does not support TypeScript 7 yet.
- `packages/shared` is used as TypeScript source with no build step, and the server runs through `tsx`.
- Web tests use happy-dom.
