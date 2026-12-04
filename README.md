# Handoff

A self-hosted kanban board for handing tasks to coding agents.

![The Handoff board: tasks move from To do to In progress, Needs you, Ready to check and Done](docs/images/board.png)

Someone writes down what they need and presses **Start**. A coding agent (Claude Code, or Codex)
picks it up on your server and works on it in its own git branch. If it needs to know something,
it asks on the card, and the person answers there. When it is done, the task comes back to be
checked, with a pull request and a preview link when the project has them. Merging stays a
human decision.

Handoff is built for **non-technical requesters first**: plain words, one obvious next step on
every task, usable from a phone. Developers get the same board plus agent settings, plan mode,
raw logs, the diff, usage, and a command to continue any session in their own terminal.

## How it works

```
 To do ──Start──▶ In progress ──▶ Ready to check ──Approve──▶ Done
                   │      ▲
          question │      │ answer
                   ▼      │
                 Needs you
```

1. **Write a task.** Title, as much detail as you like, screenshots if they help.
2. **Start it.** Press Start or drag the card to In progress. Handoff makes a fresh
   [git worktree](https://git-scm.com/docs/git-worktree) on a new branch and starts the agent's
   official CLI in it.
3. **Answer questions.** When requirements are unclear the agent asks instead of guessing. The card
   moves to **Needs you**, and you get a Telegram message if you set that up. Answer on the card and
   the agent continues from where it stopped.
4. **Check the result.** Handoff pushes the branch, opens a pull request with `gh`, and shows a
   preview link if the project has one. Approve it, or ask for changes in plain words and the same
   agent session carries on.

Optional **plan mode** makes the agent write a short plan first, and starts building only after
someone approves it.

## Screenshots

| The agent asks instead of guessing | Plan mode: approve before it builds |
|---|---|
| ![A question from the agent with suggested answers](docs/images/question.png) | ![A plan in plain words with approve and change buttons](docs/images/plan.png) |

<p align="center"><img src="docs/images/phone.png" width="300" alt="The board on a phone"><br><em>Works on a phone</em></p>

## Features

- Kanban board with drag and drop and live updates
- Requester and developer views, with per-project membership
- Questions and answers on the card (`ask_user`), with progress notes while the agent works
- Plan mode: plan, review, approve, build
- Pull requests through the GitHub CLI and per-branch preview links from a URL pattern
- Telegram notifications when someone is needed
- Adapters for Claude Code and Codex. Claude Code is the tested one, see [Status](#status).
- Works with any language the server can build. Handoff detects the commands a project needs
  (`pnpm`, `composer`, `php artisan`, `cargo`, `go`, `pytest` and others) and allows only those.

## Safety model

Agents run code on your machine, so Handoff is strict about where they can do it:

- **Every run has its own worktree and branch.** A run never touches the main checkout or another
  task's work.
- **No deploys, no pushes to the default branch.** Handoff pushes the task's branch and opens a pull
  request. A person merges it.
- **Minimal environment.** The agent process gets `PATH`, `HOME` and a few locale variables, and
  nothing else from Handoff's environment: no database URL, no tokens.
- **The agent tool endpoint is local only.** The MCP endpoint that agents call is authenticated
  with a per-run token, and requests that come through a proxy or tunnel are refused.
- **Only the official CLIs.** Handoff starts `claude` or `codex` as a child process. It never
  reads their credentials and never calls a model API itself.

Run Handoff on a **server of its own**, as a dedicated user, with no production credentials on it.
See [SECURITY.md](SECURITY.md).

### About subscriptions

Handoff uses whatever account the `claude` or `codex` CLI on the server is logged in to. You are
responsible for using that account within its provider's terms. Personal plans are generally meant
for one person. If several people hand tasks to agents, log the CLI in to an account meant for that,
such as a Claude Team or Enterprise plan or an Anthropic Console (API) account.

## Quick start (local)

You need Node 22+, pnpm 10, Docker, git, and the [Claude Code](https://docs.claude.com/en/docs/claude-code)
CLI installed and logged in.

```bash
git clone <this repository> handoff && cd handoff
cp .env.example .env
pnpm install
pnpm db:up && pnpm db:migrate                       # Postgres in Docker on port 54320
pnpm user:create --email you@example.com --name "You" --role dev   # asks for a password
pnpm dev
```

Open http://localhost:5173 and log in. In **Settings**, press **Add a project** and either pick a
repository from the list or paste a Git link. Then add a task and press **Start now**.

To try the agent runner on its own without the UI:

```bash
pnpm runner:try --repo /path/to/a/repo --prompt "Add a README section about tests"
```

## Deploying

Handoff runs as one Node process (web app, API, job queue and runner) next to Postgres, behind a
Cloudflare Tunnel or Tailscale. It does not need a public port. Step-by-step instructions and a
systemd unit are in [`deploy/`](deploy/README.md).

The server also needs the toolchains of the projects you hand to it. For a Laravel project, for
example, install PHP with the usual extensions and Composer.

A plain VPS is the simplest place to run Handoff. Container platforms work, but the agent CLI
login, the repositories and the worktrees all have to live on persistent volumes, and a redeploy
stops any agent that is working.

## Configuration

All settings are in `.env`, and [`.env.example`](.env.example) explains each one. The main ones:

| Setting | What it is |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `WEB_ORIGIN`, `PUBLIC_URL` | The address people open in their browser |
| `REPOS_ROOT` | Where repositories live. Ones found here are offered when adding a project. |
| `WORKTREES_ROOT` | Where task worktrees are created |
| `MAX_CONCURRENT_RUNS` | How many agents may work at once |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional notifications |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Optional Cloudflare Turnstile check on the login form |

Per-project settings (agent and model, instructions for the agent, allowed commands, preview URL
pattern) are in the app under **Settings**.

## Status

| | |
|---|---|
| Board, roles, questions loop, plan mode, delivery, notifications | Built and tested end to end with the real Claude Code CLI |
| Codex adapter | Built. The success path has not been verified against the real CLI yet. |
| Preparing a work copy (installing dependencies, `.env`) | Left to the agent for now. A built-in preparation step is planned. |

## Development

```bash
pnpm test        # Vitest everywhere (server tests need `pnpm db:up`)
pnpm typecheck
pnpm lint
```

| Path | What it is |
|---|---|
| `apps/server` | Hono API, pg-boss queue, agent runner, MCP endpoint (Node 22, Drizzle, Postgres) |
| `apps/web` | React + Vite + Tailwind board |
| `packages/shared` | Types, zod schemas and the task state machine, used by both |
| `docs/SPEC.md` | The design: lifecycle, architecture, data model, API |
| `deploy/` | VPS instructions and systemd unit |

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

[MIT](LICENSE)
