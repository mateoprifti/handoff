import { describe, expect, it } from 'vitest';
import { createTurnstile } from './turnstile';

type Sent = { url: string; body: URLSearchParams };

function fakeCloudflare(reply: () => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url, body: init?.body as URLSearchParams });
    return reply();
  }) as typeof globalThis.fetch;
  return { sent, fetch };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('createTurnstile', () => {
  it('is off unless both keys are set', () => {
    expect(createTurnstile({ siteKey: undefined, secretKey: undefined })).toBeNull();
    expect(createTurnstile({ siteKey: 'site', secretKey: undefined })).toBeNull();
    expect(createTurnstile({ siteKey: undefined, secretKey: 'secret' })).toBeNull();
    expect(createTurnstile({ siteKey: 'site', secretKey: 'secret' })?.siteKey).toBe('site');
  });

  it('asks Cloudflare about the token, with the secret and the visitor address', async () => {
    const cf = fakeCloudflare(() => json({ success: true }));
    const turnstile = createTurnstile({ siteKey: 'site', secretKey: 'secret', fetch: cf.fetch })!;

    expect(await turnstile.verify('token-1', '203.0.113.7')).toBe(true);
    expect(cf.sent).toHaveLength(1);
    expect(cf.sent[0]!.url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(Object.fromEntries(cf.sent[0]!.body)).toEqual({ secret: 'secret', response: 'token-1', remoteip: '203.0.113.7' });
  });

  it('says no when Cloudflare says no, errors, or cannot be reached', async () => {
    const no = createTurnstile({ siteKey: 's', secretKey: 'k', fetch: fakeCloudflare(() => json({ success: false })).fetch })!;
    const broken = createTurnstile({ siteKey: 's', secretKey: 'k', fetch: fakeCloudflare(() => json({}, 500)).fetch })!;
    const offline = createTurnstile({
      siteKey: 's',
      secretKey: 'k',
      fetch: fakeCloudflare(() => Promise.reject(new TypeError('fetch failed'))).fetch,
    })!;

    expect(await no.verify('token')).toBe(false);
    expect(await broken.verify('token')).toBe(false);
    expect(await offline.verify('token')).toBe(false);
  });

  it('does not call Cloudflare for an empty token', async () => {
    const cf = fakeCloudflare(() => json({ success: true }));
    const turnstile = createTurnstile({ siteKey: 's', secretKey: 'k', fetch: cf.fetch })!;
    expect(await turnstile.verify('')).toBe(false);
    expect(cf.sent).toHaveLength(0);
  });
});
