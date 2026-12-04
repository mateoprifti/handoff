// In-process pub/sub behind the SSE endpoints (SPEC §4: per-task and per-board channels).
// Single process in v1; if the worker moves to its own process this becomes Postgres LISTEN/NOTIFY.

export interface HubEvent {
  type: string;
  data: unknown;
}

type Listener = (event: HubEvent) => void;

export interface Hub {
  publish(channel: string, event: HubEvent): void;
  /** Returns the unsubscribe function. */
  subscribe(channel: string, listener: Listener): () => void;
}

export const boardChannel = (projectId: string) => `board:${projectId}`;
export const taskChannel = (taskId: number) => `task:${taskId}`;

export function createHub(): Hub {
  const channels = new Map<string, Set<Listener>>();

  return {
    publish(channel, event) {
      for (const listener of channels.get(channel) ?? []) {
        try {
          listener(event);
        } catch {
          // a broken subscriber must not affect the others or the publisher
        }
      }
    },
    subscribe(channel, listener) {
      const listeners = channels.get(channel) ?? new Set();
      channels.set(channel, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) channels.delete(channel);
      };
    },
  };
}
