import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cloneRepo, discoverRepos, inspectRepo, isGitLink, nameFromLink, prettyName, sameRepoLink, slugFrom } from './inspect';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const tmp = (prefix: string) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

function makeRepo(dir: string, files: Record<string, string> = { 'README.md': 'hi\n' }, branch = 'main') {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  git(dir, 'add', '.');
  git(dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');
  return dir;
}

describe('inspectRepo', () => {
  it('works out the name, main branch and the commands the project needs', async () => {
    const repo = makeRepo(join(tmp('handoff-insp-'), 'flower-shop_site'), { 'package.json': '{}', 'pnpm-lock.yaml': '' });
    expect(await inspectRepo(repo)).toEqual({
      ok: true,
      path: repo,
      name: 'Flower shop site',
      defaultBranch: 'main',
      commands: ['pnpm'],
      setupCommand: 'pnpm install --frozen-lockfile',
      hasRemote: false,
    });
  });

  it('suggests a setup command that gets a Laravel copy working', async () => {
    const repo = makeRepo(join(tmp('handoff-insp-'), 'r'), {
      'composer.json': '{}',
      artisan: '',
      'package.json': '{"scripts":{"build":"vite build"}}',
      'package-lock.json': '',
    });
    const found = await inspectRepo(repo);
    expect(found.ok && found.setupCommand.split('\n')).toEqual([
      'if [ -f "$HANDOFF_REPO_PATH/.env" ]; then cp "$HANDOFF_REPO_PATH/.env" .env; elif [ -f .env.example ]; then cp .env.example .env; fi',
      'composer install --no-interaction --no-progress',
      "grep -q '^APP_KEY=.' .env || php artisan key:generate --no-interaction",
      'npm ci --no-audit --no-fund',
      'npm run build',
    ]);
  });

  it.each([
    [{ 'package.json': '{}' }, 'npm install --no-audit --no-fund'],
    [{ 'package.json': '{}', 'yarn.lock': '' }, 'yarn install --frozen-lockfile'],
    [{ 'composer.json': '{}' }, 'composer install --no-interaction --no-progress'],
    [{ 'go.mod': '' }, ''],
  ])('suggests setup for %j', async (files, setupCommand) => {
    const repo = makeRepo(join(tmp('handoff-insp-'), 'r'), files as Record<string, string>);
    expect(await inspectRepo(repo)).toMatchObject({ ok: true, setupCommand });
  });

  it.each([
    [{ 'package.json': '{}', 'package-lock.json': '' }, ['npm']],
    [{ 'package.json': '{}', 'yarn.lock': '' }, ['yarn']],
    [{ 'package.json': '{}' }, ['npm']],
    [{ 'composer.json': '{}', artisan: '' }, ['composer', 'php artisan']],
    [{ 'pyproject.toml': '' }, ['python', 'pytest']],
    [{ 'Cargo.toml': '' }, ['cargo']],
    [{ 'go.mod': '' }, ['go']],
    [{ Makefile: '', 'package.json': '{}', 'pnpm-lock.yaml': '' }, ['pnpm', 'make']],
    [{ 'README.md': '' }, []],
  ])('detects commands for %j', async (files, commands) => {
    const repo = makeRepo(join(tmp('handoff-insp-'), 'r'), files as Record<string, string>);
    expect(await inspectRepo(repo)).toMatchObject({ ok: true, commands });
  });

  it('a folder inside a repository points at the repository itself', async () => {
    const repo = makeRepo(join(tmp('handoff-insp-'), 'shop'));
    mkdirSync(join(repo, 'src'));
    expect(await inspectRepo(join(repo, 'src'))).toMatchObject({ ok: true, path: repo });
  });

  it('prefers the branch the remote calls its default over whatever is checked out', async () => {
    const base = tmp('handoff-insp-');
    const source = makeRepo(join(base, 'source'), undefined, 'trunk');
    git(base, 'clone', '-q', source, 'copy');
    git(join(base, 'copy'), 'checkout', '-q', '-b', 'experiment');
    expect(await inspectRepo(join(base, 'copy'))).toMatchObject({ ok: true, defaultBranch: 'trunk', hasRemote: true });
  });

  it.each([
    ['relative/path', 'Use the full path, starting with /.'],
    ['/nonexistent/handoff/repo', 'That folder does not exist on the server.'],
  ])('%s → %s', async (path, problem) => {
    expect(await inspectRepo(path)).toEqual({ ok: false, problem });
  });

  it('says so when the folder is not a git repository, or has no commits yet', async () => {
    const plain = tmp('handoff-plain-');
    expect(await inspectRepo(plain)).toEqual({ ok: false, problem: 'That folder is not a git repository.' });
    const empty = join(tmp('handoff-insp-'), 'empty');
    mkdirSync(empty);
    git(empty, 'init', '-q', '-b', 'main');
    expect(await inspectRepo(empty)).toEqual({ ok: false, problem: 'That repository has no commits yet. Make a first commit, then add it.' });
  });

  it('a file is not a folder', async () => {
    const repo = makeRepo(join(tmp('handoff-insp-'), 'r'));
    expect(await inspectRepo(join(repo, 'README.md'))).toEqual({ ok: false, problem: 'That is a file, not a folder.' });
  });
});

describe('discoverRepos', () => {
  it('finds repositories one and two folders deep, skipping ones already added', async () => {
    const root = tmp('handoff-disc-');
    const a = makeRepo(join(root, 'alpha'));
    const b = makeRepo(join(root, 'clients', 'beta'));
    const c = makeRepo(join(root, 'gamma'));
    mkdirSync(join(root, 'not-a-repo'));
    writeFileSync(join(root, 'file.txt'), '');

    const found = await discoverRepos(root, [c]);
    expect(found.map((r) => r.path).sort()).toEqual([a, b].sort());
    expect(found.find((r) => r.path === b)).toMatchObject({ name: 'Beta', defaultBranch: 'main' });
  });

  it('is empty when the folder does not exist', async () => {
    expect(await discoverRepos('/nonexistent/handoff/root', [])).toEqual([]);
  });
});

describe('git links', () => {
  it.each(['https://github.com/acme/shop.git', 'https://gitlab.com/a/b/c', 'git@github.com:acme/shop.git', 'ssh://git@host.example/acme/shop.git'])(
    'accepts %s',
    (link) => expect(isGitLink(link)).toBe(true),
  );

  it.each(['/srv/repos/shop', 'file:///etc', 'ext::sh -c id', '--upload-pack=x', 'http://insecure.example/a.git', 'github.com/acme/shop', ''])(
    'rejects %j',
    (link) => expect(isGitLink(link)).toBe(false),
  );

  it('takes a readable name from a link', () => {
    expect(nameFromLink('https://github.com/acme/flower-shop.git')).toBe('Flower shop');
    expect(nameFromLink('git@github.com:acme/Shop_API.git')).toBe('Shop API');
  });
});

describe('sameRepoLink', () => {
  it.each([
    ['https://github.com/acme/shop.git', 'https://github.com/acme/shop'],
    ['https://github.com/acme/shop/', 'https://github.com/Acme/Shop.git'],
    ['git@github.com:acme/shop.git', 'https://github.com/acme/shop'],
    ['ssh://git@github.com/acme/shop.git', 'git@github.com:acme/shop'],
  ])('%s is the same repository as %s', (a, b) => expect(sameRepoLink(a, b)).toBe(true));

  it.each([
    ['https://github.com/acme/shop.git', 'https://github.com/acme/shop-api.git'],
    ['https://github.com/acme/shop.git', 'https://gitlab.com/acme/shop.git'],
    ['https://github.com/acme/shop.git', ''],
  ])('%s is not %j', (a, b) => expect(sameRepoLink(a, b)).toBe(false));
});

describe('names and slugs', () => {
  it('prettyName turns a folder name into a title', () => {
    expect(prettyName('flower-shop_site')).toBe('Flower shop site');
    expect(prettyName('API')).toBe('API');
  });

  it('slugFrom makes a safe short name and avoids taken ones', () => {
    expect(slugFrom('Flower Shop!', [])).toBe('flower-shop');
    expect(slugFrom('Flower Shop!', ['flower-shop', 'flower-shop-2'])).toBe('flower-shop-3');
    expect(slugFrom('🙂', [])).toBe('project');
    expect(slugFrom('x'.repeat(80), []).length).toBeLessThanOrEqual(40);
  });
});

describe('cloneRepo', () => {
  it('clones into the repos folder under the given name, without clobbering what is there', async () => {
    const base = tmp('handoff-clone-');
    const source = makeRepo(join(base, 'source'));
    const root = join(base, 'repos');
    const first = await cloneRepo(source, root, 'shop');
    expect(first).toBe(join(root, 'shop'));
    expect(git(first, 'log', '--format=%s')).toBe('init');
    expect(await cloneRepo(source, root, 'shop')).toBe(join(root, 'shop-2'));
  });

  it('explains a failed clone without leaking the command', async () => {
    const base = tmp('handoff-clone-');
    await expect(cloneRepo(join(base, 'missing'), join(base, 'repos'), 'x')).rejects.toThrow(
      /Could not copy that repository/,
    );
  });
});
