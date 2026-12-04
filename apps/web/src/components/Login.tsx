import { useEffect, useState, type FormEvent } from 'react';
import { api, fieldErrors, type Me } from '../lib/api';
import { HUMAN_CHECK } from '../lib/copy';
import { HumanCheck } from './HumanCheck';
import { Button, Field, Input, Logo, Problem } from './ui';

export function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // Cloudflare Turnstile, when the server has it turned on.
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [resetCheck, setResetCheck] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .authConfig()
      .then((config) => !cancelled && setSiteKey(config.turnstileSiteKey))
      .catch(() => {}); // an older server has no config: log in without the check
    return () => {
      cancelled = true;
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblem(null);
    setFields({});
    if (siteKey && !token) {
      setProblem(HUMAN_CHECK.waiting);
      return;
    }
    setBusy(true);
    try {
      onLogin(await api.login(email, password, token ?? undefined));
    } catch (error) {
      const byField = fieldErrors(error);
      setFields(byField);
      if (Object.keys(byField).length === 0) setProblem((error as Error).message);
      if (siteKey) setResetCheck((n) => n + 1); // each token works once
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[radial-gradient(60rem_30rem_at_50%_-10%,var(--color-accent-soft),transparent)] px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mb-7 flex flex-col items-center text-center">
          <Logo className="size-11" />
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">Log in to Handoff</h1>
          <p className="mt-1.5 text-sm text-ink-2">Write down what you need. It gets built, and comes back to you to check.</p>
        </div>
        <form onSubmit={submit} noValidate className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-raised">
          <Field label="Email" error={fields.email}>
            <Input type="email" autoComplete="username" autoFocus value={email} placeholder="you@company.com" onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Password" error={fields.password}>
            <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {siteKey && (
            <HumanCheck siteKey={siteKey} resetKey={resetCheck} onToken={setToken} onError={() => setProblem(HUMAN_CHECK.failed)} />
          )}
          <Problem>{problem}</Problem>
          <Button type="submit" variant="primary" size="lg" className="w-full" busy={busy}>
            Log in
          </Button>
        </form>
        <p className="mt-5 text-center text-[13px] text-ink-3">No account? Ask the person who runs Handoff to add you.</p>
      </div>
    </main>
  );
}
