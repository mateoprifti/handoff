import { describe, expect, it } from 'vitest';
import { createTelegramNotifier } from './telegram';

function setup(config: Partial<Parameters<typeof createTelegramNotifier>[0]> = {}) {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const notifier = createTelegramNotifier({
    botToken: 'BOT:TOKEN',
    defaultChatId: '111',
    publicUrl: 'https://handoff.example.com/',
    fetch: async (url, init) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response('{"ok":true}');
    },
    ...config,
  });
  return { notifier, sent };
}

const task = { id: 42, title: 'Fix <login> & more' };

describe('telegram notifier', () => {
  it.each([
    ['needs_input', /has a question for you/],
    ['plan_review', /plan is ready/],
    ['review', /Ready for you to check/],
    ['failed', /went wrong/],
  ] as const)('tells the requester when a task reaches %s, with a link to it', async (status, text) => {
    const { notifier, sent } = setup();
    await notifier!({ task, status, event: status === 'failed' ? 'error' : 'x', chatId: '999' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://api.telegram.org/botBOT:TOKEN/sendMessage');
    expect(sent[0]!.body.chat_id).toBe('999');
    expect(sent[0]!.body.text).toMatch(text);
    expect(sent[0]!.body.text).toContain('https://handoff.example.com/task/42');
  });

  it('escapes the title so it cannot break or inject formatting', async () => {
    const { notifier, sent } = setup();
    await notifier!({ task, status: 'review', event: 'finished', chatId: null });
    expect(sent[0]!.body.text).toContain('Fix &lt;login&gt; &amp; more');
    expect(sent[0]!.body.parse_mode).toBe('HTML');
  });

  it('falls back to the default chat when the person has none', async () => {
    const { notifier, sent } = setup();
    await notifier!({ task, status: 'review', event: 'finished', chatId: null });
    expect(sent[0]!.body.chat_id).toBe('111');
  });

  it.each(['backlog', 'queued', 'running', 'done'] as const)('stays quiet for %s', async (status) => {
    const { notifier, sent } = setup();
    await notifier!({ task, status, event: 'x', chatId: '999' });
    expect(sent).toEqual([]);
  });

  it('stays quiet when someone cancelled the task themselves', async () => {
    const { notifier, sent } = setup();
    await notifier!({ task, status: 'failed', event: 'cancel', chatId: '999' });
    expect(sent).toEqual([]);
  });

  it('sends nothing when there is nobody to send to', async () => {
    const { notifier, sent } = setup({ defaultChatId: undefined });
    await notifier!({ task, status: 'review', event: 'finished', chatId: null });
    expect(sent).toEqual([]);
  });

  it('is switched off entirely without a bot token', () => {
    expect(createTelegramNotifier({ botToken: undefined, defaultChatId: '1', publicUrl: 'https://x' })).toBeNull();
  });

  it('a Telegram outage never throws into the caller', async () => {
    const { notifier } = setup({
      fetch: async () => {
        throw new Error('network down');
      },
    });
    await expect(notifier!({ task, status: 'review', event: 'finished', chatId: '9' })).resolves.toBeUndefined();
  });
});
