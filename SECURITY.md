# Security

## What Handoff protects, and what it does not

Handoff lets people start coding agents that run commands on your server. Treat it like a CI
runner that accepts jobs from your team:

- **Anyone who can start a task can get code run on the server.** Only give accounts to people you
  would trust with that. Requesters cannot change agent settings, but they write the task the agent
  follows.
- **Agents can run the commands allowed for a project** (for example `composer`, `php artisan`,
  `pnpm`) inside their worktree. Those tools can run scripts from the repository, so anything the
  Handoff user can read or reach over the network, the agent can too.
- **The agent CLI's login lives on the server.** Anyone with a shell as the Handoff user can use it.

## Recommended setup

- Use a **server of its own**, not one that runs production services or holds production data.
- Run Handoff as a **dedicated user without sudo**. The systemd unit in `deploy/` limits writes to the
  app's data folder, the repositories and the worktrees.
- Keep **no production credentials** on the server: no deploy keys with production access, no cloud
  credentials, no production `.env` files. Give `gh` or the deploy key only the right to push
  branches and open pull requests.
- Protect the default branch on your Git host, so a merge always needs a person.
- Do **not open a public port**. Reach the app through Cloudflare Tunnel or Tailscale. The agent
  endpoint (`/mcp/...`) refuses requests that arrive through a proxy or tunnel.
- Use strong passwords. Login attempts are rate limited per account.
- If the app is reachable from the internet, turn on the Cloudflare Turnstile check on the login form
  (`TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` in `.env`) to keep bots away from it.

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's **Report a vulnerability**
button on the repository's Security tab, which sends a private report to the maintainer. Include what
you found, how to reproduce it, and what an attacker could do with it.
