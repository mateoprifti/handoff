// Slows down password guessing: after `max` failures for one key within the window, further
// tries are refused until old failures age out. In memory: fine for one process, and a restart
// only ever makes it more lenient.

export interface AttemptLimiter {
  blocked(key: string): boolean;
  failed(key: string): void;
  succeeded(key: string): void;
  size(): number;
}

export function createAttemptLimiter(opts: {
  max: number;
  windowMs: number;
  /** Upper bound on tracked keys, so made-up emails cannot fill memory. */
  maxKeys?: number;
  now?: () => number;
}): AttemptLimiter {
  const now = opts.now ?? Date.now;
  const maxKeys = opts.maxKeys ?? 10_000;
  const failures = new Map<string, number[]>();

  const recent = (key: string) => (failures.get(key) ?? []).filter((at) => now() - at < opts.windowMs);

  return {
    blocked: (key) => recent(key).length >= opts.max,
    failed(key) {
      const times = [...recent(key), now()];
      failures.delete(key); // re-insert so the map stays ordered by last failure
      failures.set(key, times);
      while (failures.size > maxKeys) failures.delete(failures.keys().next().value!);
    },
    succeeded: (key) => void failures.delete(key),
    size: () => failures.size,
  };
}
