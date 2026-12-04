import { describe, expect, it } from 'vitest';
import { agentEnv } from './agentEnv';

describe('agentEnv', () => {
  it('passes through only what a CLI needs to run', () => {
    expect(
      agentEnv({
        HOME: '/home/agent',
        USER: 'agent',
        PATH: '/usr/bin',
        LANG: 'en_US.UTF-8',
        DATABASE_URL: 'postgres://secret',
        ANTHROPIC_API_KEY: 'sk-secret',
        GITHUB_TOKEN: 'ghp-secret',
        TELEGRAM_BOT_TOKEN: 'secret',
      }),
    ).toEqual({ HOME: '/home/agent', USER: 'agent', PATH: '/usr/bin', LANG: 'en_US.UTF-8' });
  });

  it('skips variables that are not set', () => {
    expect(agentEnv({ PATH: '/usr/bin', HOME: undefined })).toEqual({ PATH: '/usr/bin' });
  });
});
