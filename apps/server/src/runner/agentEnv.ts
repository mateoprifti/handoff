// SPEC §8: agents get a minimal environment. Anything not listed here (database URL,
// API keys, tokens) never reaches the child process.
const PASSED_THROUGH = ['HOME', 'USER', 'LOGNAME', 'PATH', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR'];

export function agentEnv(
  source: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PASSED_THROUGH) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}
