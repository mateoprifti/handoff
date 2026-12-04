import { PgBoss } from 'pg-boss';
import { runJobSchema, type RunJob, type RunQueue } from './types';

const QUEUE = 'agent-runs';

/** The run queue on pg-boss (SPEC §4.1). Jobs live in Postgres, so they survive restarts. */
export function createPgBossQueue(databaseUrl: string): RunQueue {
  const boss = new PgBoss(databaseUrl);
  boss.on('error', (error) => console.error('pg-boss:', error));

  let ready: Promise<void> | undefined;
  const ensureStarted = () =>
    (ready ??= (async () => {
      await boss.start();
      await boss.createQueue(QUEUE, {
        // The runner decides what a failed run means; a job is never re-run behind its back.
        retryLimit: 0,
        // An agent run can take hours. Past this, pg-boss gives up on a job that never reported back.
        expireInSeconds: 24 * 60 * 60,
      });
    })());

  return {
    async enqueue(job, opts) {
      await ensureStarted();
      const id = await boss.send(QUEUE, job, { priority: opts.priority });
      if (id === null) throw new Error('The queue did not accept the job');
    },

    async start(handler, concurrency) {
      await ensureStarted();
      // One job per fetch, `concurrency` independent workers = the global run limit.
      await boss.work<RunJob>(
        QUEUE,
        { localConcurrency: concurrency, batchSize: 1, pollingIntervalSeconds: 1 },
        async (jobs) => {
          for (const job of jobs) {
            const parsed = runJobSchema.safeParse(job.data);
            if (!parsed.success) {
              console.error(`pg-boss: ignoring malformed job ${job.id}`);
              continue;
            }
            await handler(parsed.data);
          }
        },
      );
    },

    async stop() {
      if (!ready) return;
      await ready.catch(() => {});
      ready = undefined;
      await boss.stop({ graceful: true, timeout: 5000 });
    },
  };
}
