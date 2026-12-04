# Deploying Handoff on a VPS

One Node process serves the web app, the API, the job queue worker and the agent runner.
Postgres runs next to it. Nothing listens on a public port: people reach it through a
Cloudflare Tunnel or Tailscale, and the app has its own login either way.

These steps assume Debian/Ubuntu and are meant to be run by you, by hand, once.

## 1. A dedicated user

```bash
sudo adduser --disabled-password --gecos "" handoff
sudo mkdir -p /opt/handoff /srv/handoff/repos /srv/handoff/worktrees
sudo chown -R handoff:handoff /opt/handoff /srv/handoff
```

Everything the agents can touch lives under `/srv/handoff`. Do not give this user sudo,
and do not put production credentials in its home folder or environment.

## 2. Tools (as root)

- Node 22 and pnpm 10 (`corepack enable`)
- Docker (for Postgres), or a Postgres 17 you already run
- git, and `gh` if you want pull requests opened automatically

## 3. The agent CLIs (as `handoff`)

```bash
sudo -iu handoff
curl -fsSL https://claude.ai/install.sh | bash     # installs to ~/.local/bin
claude                                             # log in once with your subscription, then exit
# optional: npm i -g @openai/codex && codex login
# optional: gh auth login                          # lets Handoff open pull requests
git config --global user.name  "Handoff"
git config --global user.email "handoff@your-domain"
```

Handoff only ever starts these CLIs as child processes. It never reads their credentials.

## 4. The app (as `handoff`)

```bash
cd /opt/handoff
git clone <this repository> .
pnpm install
cp .env.example .env
```

Edit `.env`:

| Setting | Value |
|---|---|
| `DATABASE_URL` | a strong password instead of `handoff`; change it in `docker-compose.yml` too |
| `WEB_ORIGIN` | the public address, e.g. `https://handoff.example.com` |
| `PUBLIC_URL` | the same address (used in notification links) |
| `ATTACHMENTS_DIR` | `/opt/handoff/data/attachments` |
| `REPOS_ROOT` | `/srv/handoff/repos` (repositories here are offered when adding a project; Git links are copied here) |
| `WORKTREES_ROOT` | `/srv/handoff/worktrees` |
| `MAX_CONCURRENT_RUNS` | how many agents may work at once (2 is a good start) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | optional, see below |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | optional: a Cloudflare Turnstile widget for your hostname, to keep bots off the login form |

Then:

```bash
pnpm db:up            # Postgres, bound to 127.0.0.1 only
pnpm db:migrate
pnpm build            # builds the web app into apps/web/dist
pnpm user:create --email you@example.com --name "You" --role dev   # asks for a password
```

## 5. Run it as a service (as root)

```bash
cp /opt/handoff/deploy/handoff.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now handoff
journalctl -u handoff -f      # should print: handoff server listening on http://127.0.0.1:3000
```

If your repositories or worktrees live somewhere other than `/srv/handoff`, change
`ReadWritePaths` in the unit file.

## 6. Make it reachable

**Cloudflare Tunnel:** point a public hostname at `http://127.0.0.1:3000`. The app refuses
requests to its agent endpoint (`/mcp/...`) that arrive through a tunnel or proxy, so that
endpoint stays local even though the rest is public.

**Tailscale:** `tailscale serve --bg 3000`, and use the tailnet address as `WEB_ORIGIN`.

## 7. First project

Log in, open **Settings**, and press **Add a project**. Then either:

- pick a repository from **Found on this server** (anything cloned under `/srv/handoff/repos`), or
- paste a Git link, and Handoff copies it there itself.

Handoff works out the name, the main branch and the commands the agent needs. For pull requests,
the `handoff` user must be able to push branches to `origin` (a deploy key with write access works
well). Per-branch preview links and the other rarely-needed settings are under **Advanced settings**.

Then add people under **People** and tick the projects each of them may use.

## Telegram notifications (optional)

1. Create a bot with [@BotFather](https://t.me/BotFather) and put its token in `TELEGRAM_BOT_TOKEN`.
2. Each person opens a chat with the bot and sends any message. Their chat id is the number
   shown by `https://api.telegram.org/bot<token>/getUpdates`. Enter it for that person in Settings.
3. `TELEGRAM_CHAT_ID` is a fallback for people without their own chat id.

People are told when a task has a question for them, has a plan to approve, is ready to
check, or stopped.

## Updating

```bash
sudo -iu handoff bash -c 'cd /opt/handoff && git pull && pnpm install && pnpm db:migrate && pnpm build'
sudo systemctl restart handoff
```

A restart stops running agents. Their tasks show as stopped with "The server restarted while
the agent was working", and **Try again** continues the same session.

## Backups

The database (`docker compose exec postgres pg_dump -U handoff handoff`) and
`/opt/handoff/data/attachments`. The work itself is in git.
