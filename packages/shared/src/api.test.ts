import { describe, expect, it } from 'vitest';
import { createProjectSchema, loginSchema, updateProjectSchema, updateTaskSchema } from './api';

const project = { source: '/srv/repos/demo' };

describe('createProjectSchema', () => {
  it('needs only where the code is; the rest is optional and worked out by the server', () => {
    expect(createProjectSchema.parse(project)).toEqual({
      source: '/srv/repos/demo',
      defaultAgent: 'claude',
      defaultModel: null,
      agentInstructions: '',
      previewUrlPattern: null,
    });
  });

  it('accepts a Git link as the source', () => {
    expect(createProjectSchema.safeParse({ source: ' https://github.com/acme/shop.git ' }).data?.source).toBe(
      'https://github.com/acme/shop.git',
    );
  });

  it('says in plain words what is missing', () => {
    const result = createProjectSchema.safeParse({ source: '  ' });
    expect(result.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['source', 'Say where the code is: a folder on the server or a Git link.'],
    ]);
    expect(createProjectSchema.safeParse({}).error?.issues[0]?.message).toBe(
      'Say where the code is: a folder on the server or a Git link.',
    );
  });

  it.each(['relative/path', '/srv/../etc', '/srv/repos/..'])('rejects work folder %j', (worktreesRoot) => {
    const result = createProjectSchema.safeParse({ ...project, worktreesRoot });
    expect(result.error?.issues[0]).toMatchObject({ path: ['worktreesRoot'] });
  });

  it.each(['Demo', '-demo', 'de mo', '../x'])('rejects short name %j with a readable reason', (slug) => {
    const result = createProjectSchema.safeParse({ ...project, slug });
    expect(result.error?.issues[0]?.message).toBe('Use lowercase letters, digits and dashes (up to 40).');
  });

  it.each(['pnpm', 'npm test', 'php artisan', './vendor/bin/pest', 'make build-dev'])(
    'accepts allowed command %j',
    (command) => {
      expect(createProjectSchema.safeParse({ ...project, allowedCommands: [command] }).success).toBe(true);
    },
  );

  it.each(['pnpm *', 'a && b', 'rm -rf $(pwd)', 'x; y', 'Bash(pnpm)', 'a,b', 'a | b', '', ' '])(
    'rejects allowed command %j',
    (command) => {
      expect(createProjectSchema.safeParse({ ...project, allowedCommands: [command] }).success).toBe(false);
    },
  );
});

describe('updateProjectSchema', () => {
  it('does not accept a slug change', () => {
    expect(updateProjectSchema.parse({ name: 'New', slug: 'other' })).toEqual({ name: 'New' });
  });

  it('does not invent defaults for fields that were not sent', () => {
    expect(updateProjectSchema.parse({ name: 'New' })).toEqual({ name: 'New' });
  });

  it('rejects an empty update', () => {
    expect(updateProjectSchema.safeParse({}).success).toBe(false);
    expect(updateTaskSchema.safeParse({}).success).toBe(false);
  });
});

describe('loginSchema', () => {
  it('normalizes the email', () => {
    expect(loginSchema.parse({ email: '  Teo@Example.COM ', password: 'x' }).email).toBe('teo@example.com');
  });

  it('does not trim the password', () => {
    expect(loginSchema.parse({ email: 'a@b.co', password: ' p ' }).password).toBe(' p ');
  });
});
