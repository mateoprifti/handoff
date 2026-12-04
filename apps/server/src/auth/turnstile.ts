// Cloudflare Turnstile: a check, done by Cloudflare in the browser, that the login form is filled
// in by a person. The browser gets a one-time token; the server asks Cloudflare whether it is good.
// https://developers.cloudflare.com/turnstile/get-started/server-side-validation/

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export interface Turnstile {
  /** Public key the login page needs to show the widget. */
  siteKey: string;
  /** True only when Cloudflare confirms the token. Never throws: any trouble counts as "not confirmed". */
  verify: (token: string, remoteIp?: string) => Promise<boolean>;
}

/** Returns null when Turnstile is not configured. */
export function createTurnstile(config: {
  siteKey: string | undefined;
  secretKey: string | undefined;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): Turnstile | null {
  const { siteKey, secretKey } = config;
  if (!siteKey || !secretKey) return null;
  const send = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? 10_000;

  return {
    siteKey,
    async verify(token, remoteIp) {
      if (!token) return false;
      const form = new URLSearchParams({ secret: secretKey, response: token });
      if (remoteIp) form.set('remoteip', remoteIp);
      try {
        const res = await send(SITEVERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) return false;
        const outcome = (await res.json()) as { success?: unknown };
        return outcome.success === true;
      } catch {
        return false;
      }
    },
  };
}
