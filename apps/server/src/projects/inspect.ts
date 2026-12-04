import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Setting up a project should need one answer: where the code is. Everything else
// (name, main branch, the commands the agent needs) is worked out from the repository.

export interface RepoInfo {
  path: string;
  name: string;
  defaultBranch: string;
  /** Command prefixes this kind of project needs, e.g. `pnpm`. */
  commands: string[];
  /** What to run in a new task copy so it works, e.g. install packages. Empty when nothing is known. */
  setupCommand: string;
  hasRemote: boolean;
}

export type Inspection = ({ ok: true } & RepoInfo) | { ok: false; problem: string };

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args]);
  return stdout.trim();
}

/** `flower-shop_site` → `Flower shop site` */
export function prettyName(folder: string): string {
  const words = folder.replace(/\.git$/, '').replace(/[-_.]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Project';
}

/** A short name safe for folders and URLs, different from every name in `taken`. */
export function slugFrom(name: string, taken: string[]): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 34)
      .replace(/-+$/, '') || 'project';
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
}

// What the files in a repository say about the commands needed to build and test it.
const COMMAND_HINTS: [file: string, commands: string[]][] = [
  ['pnpm-lock.yaml', ['pnpm']],
  ['yarn.lock', ['yarn']],
  ['bun.lockb', ['bun']],
  ['bun.lock', ['bun']],
  ['package-lock.json', ['npm']],
  ['composer.json', ['composer']],
  ['artisan', ['php artisan']],
  ['pyproject.toml', ['python', 'pytest']],
  ['requirements.txt', ['python', 'pytest']],
  ['Cargo.toml', ['cargo']],
  ['go.mod', ['go']],
  ['Gemfile', ['bundle']],
  ['Makefile', ['make']],
];
const NODE_MANAGERS = ['pnpm', 'yarn', 'bun', 'npm'];

function detectCommands(root: string): string[] {
  const commands: string[] = [];
  for (const [file, hinted] of COMMAND_HINTS) {
    if (existsSync(join(root, file))) for (const c of hinted) if (!commands.includes(c)) commands.push(c);
  }
  // A package.json with no lockfile still means a Node project.
  if (existsSync(join(root, 'package.json')) && !commands.some((c) => NODE_MANAGERS.includes(c))) {
    commands.unshift('npm');
  }
  return commands;
}

// A new task copy has only what git tracks: no installed packages, no .env. This gets it to a
// working state. $HANDOFF_REPO_PATH is the project's own checkout on the server, so a .env kept
// there (with development settings only) is reused by every task.
const LARAVEL_SETUP = [
  'if [ -f "$HANDOFF_REPO_PATH/.env" ]; then cp "$HANDOFF_REPO_PATH/.env" .env; elif [ -f .env.example ]; then cp .env.example .env; fi',
  'composer install --no-interaction --no-progress',
  "grep -q '^APP_KEY=.' .env || php artisan key:generate --no-interaction",
];
const NODE_SETUP: Record<string, string> = {
  pnpm: 'pnpm install --frozen-lockfile',
  yarn: 'yarn install --frozen-lockfile',
  bun: 'bun install --frozen-lockfile',
  npm: 'npm ci --no-audit --no-fund',
};

function hasBuildScript(root: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
    return typeof pkg.scripts?.build === 'string';
  } catch {
    return false;
  }
}

export function suggestSetup(root: string, commands: string[]): string {
  const lines: string[] = [];
  if (commands.includes('php artisan')) lines.push(...LARAVEL_SETUP);
  else if (commands.includes('composer')) lines.push('composer install --no-interaction --no-progress');
  const node = commands.find((c) => c in NODE_SETUP);
  // npm ci needs a lockfile; without one, a plain install.
  if (node === 'npm' && !existsSync(join(root, 'package-lock.json'))) lines.push('npm install --no-audit --no-fund');
  else if (node) lines.push(NODE_SETUP[node]!);
  // Laravel pages load the built front end (public/build), so tests of pages fail without it.
  if (node && commands.includes('php artisan') && hasBuildScript(root)) lines.push(`${node} run build`);
  return lines.join('\n');
}

/** Looks at a folder on the server and says what Handoff needs to know about it, or what is wrong. */
export async function inspectRepo(path: string): Promise<Inspection> {
  const problem = (text: string): Inspection => ({ ok: false, problem: text });
  if (!isAbsolute(path)) return problem('Use the full path, starting with /.');

  const info = await stat(path).catch(() => null);
  if (!info) return problem('That folder does not exist on the server.');
  if (!info.isDirectory()) return problem('That is a file, not a folder.');

  let root: string;
  try {
    root = await realpath(await git(path, 'rev-parse', '--show-toplevel'));
  } catch {
    return problem('That folder is not a git repository.');
  }

  const current = await git(root, 'rev-parse', '--verify', '--quiet', 'HEAD').catch(() => null);
  if (current === null) return problem('That repository has no commits yet. Make a first commit, then add it.');

  // The remote's idea of the default branch, else the branch that is checked out.
  const remoteHead = await git(root, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD').catch(() => '');
  const checkedOut = await git(root, 'rev-parse', '--abbrev-ref', 'HEAD').catch(() => 'main');
  const hasRemote = (await git(root, 'remote').catch(() => '')).split('\n').includes('origin');

  const commands = detectCommands(root);
  return {
    ok: true,
    path: root,
    name: prettyName(basename(root)),
    defaultBranch: remoteHead.replace(/^origin\//, '') || (checkedOut === 'HEAD' ? 'main' : checkedOut),
    commands,
    setupCommand: suggestSetup(root, commands),
    hasRemote,
  };
}

/** Repositories under `root` (up to two folders deep) that are not projects yet. */
export async function discoverRepos(root: string, alreadyAdded: string[]): Promise<RepoInfo[]> {
  const folders = async (dir: string) =>
    (await readdir(dir, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
      .map((entry) => join(dir, entry.name));

  const candidates: string[] = [];
  for (const dir of await folders(root)) {
    if (existsSync(join(dir, '.git'))) candidates.push(dir);
    else for (const inner of await folders(dir)) if (existsSync(join(inner, '.git'))) candidates.push(inner);
  }

  const found: RepoInfo[] = [];
  for (const dir of candidates.slice(0, 50)) {
    const info = await inspectRepo(dir);
    if (info.ok && !alreadyAdded.includes(info.path)) {
      const { ok: _ok, ...repo } = info;
      found.push(repo);
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** A link git can copy from over the network. Local paths and git's exotic transports are not. */
export function isGitLink(text: string): boolean {
  return /^(https:\/\/[^\s/]+\/\S+|ssh:\/\/[^\s/]+\/\S+|[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+:\S+)$/.test(text.trim());
}

/** `host/owner/repo`, whatever way the link was written (https, ssh, with or without `.git`). */
function repoIdentity(link: string): string {
  return link
    .trim()
    .toLowerCase()
    .replace(/^(https?|ssh):\/\//, '')
    .replace(/^[^@/]+@/, '')
    .replace(':', '/')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '');
}

export function sameRepoLink(a: string, b: string): boolean {
  return repoIdentity(a) !== '' && repoIdentity(a) === repoIdentity(b);
}

/** The `origin` a repository on disk was copied from, or '' if it has none. */
export async function originOf(repoPath: string): Promise<string> {
  return git(repoPath, 'remote', 'get-url', 'origin').catch(() => '');
}

export function nameFromLink(link: string): string {
  return prettyName(link.trim().replace(/\/+$/, '').split(/[/:]/).pop() ?? '');
}

/** Copies a repository into `<reposRoot>/<slug>` (or `-2`, `-3`… if taken) and returns where it went. */
export async function cloneRepo(link: string, reposRoot: string, slug: string): Promise<string> {
  await mkdir(reposRoot, { recursive: true });
  let dest = join(reposRoot, slug);
  for (let n = 2; existsSync(dest); n++) dest = join(reposRoot, `${slug}-${n}`);
  try {
    // `--` keeps a link that starts with a dash from being read as an option.
    await run('git', ['clone', '--quiet', '--', link, dest], {
      timeout: 180_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  } catch (error) {
    console.error('clone failed:', (error as { stderr?: string }).stderr ?? error);
    throw new Error(
      'Could not copy that repository. Check the link, and that this server is allowed to read it.',
      { cause: error },
    );
  }
  return dest;
}
