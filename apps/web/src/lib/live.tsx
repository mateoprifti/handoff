import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';

// Live updates. One connection per browser tab carries the board and the open task: browsers
// allow only a handful of connections per site, and every open stream holds one of them.

type Handler = (type: string, data: unknown) => void;

/** Sent to handlers after the connection was lost and came back: refetch what may have been missed. */
export const RECONNECTED = 'reconnected';

const EVENT_TYPES = [
  'task.updated',
  'run.event',
  'question.created',
  'question.answered',
  'progress.created',
  'comment.created',
  'attachment.created',
  'attachment.deleted',
];

const LiveContext = createContext<{ subscribe(handler: Handler): () => void } | null>(null);

export function LiveProvider({
  projectId,
  taskId,
  children,
}: {
  projectId: string | null;
  taskId: number | null;
  children: ReactNode;
}) {
  const handlers = useRef(new Set<Handler>());
  const api = useMemo(
    () => ({
      subscribe(handler: Handler) {
        handlers.current.add(handler);
        return () => void handlers.current.delete(handler);
      },
    }),
    [],
  );

  useEffect(() => {
    if (typeof EventSource === 'undefined' || (projectId === null && taskId === null)) return;
    const query = new URLSearchParams();
    if (projectId !== null) query.set('projectId', projectId);
    if (taskId !== null) query.set('taskId', String(taskId));

    const emit: Handler = (type, data) => handlers.current.forEach((handler) => handler(type, data));
    let source: EventSource | null = null;
    let connectedBefore = false;

    function open() {
      source = new EventSource(`/api/stream?${query}`);
      source.addEventListener('ready', () => {
        if (connectedBefore) emit(RECONNECTED, null);
        connectedBefore = true;
      });
      for (const type of EVENT_TYPES) {
        source.addEventListener(type, (event) => {
          try {
            emit(type, JSON.parse((event as MessageEvent<string>).data));
          } catch {
            // a malformed event is not worth breaking the page for
          }
        });
      }
    }
    // A page kept in the browser's back/forward cache must not sit on a connection.
    const close = () => {
      source?.close();
      source = null;
    };
    const reopen = () => source === null && open();

    open();
    window.addEventListener('pagehide', close);
    window.addEventListener('pageshow', reopen);
    return () => {
      window.removeEventListener('pagehide', close);
      window.removeEventListener('pageshow', reopen);
      close();
    };
  }, [projectId, taskId]);

  return <LiveContext.Provider value={api}>{children}</LiveContext.Provider>;
}

/** Calls `handler` for every live event while the component is mounted. */
export function useLive(handler: Handler) {
  const context = useContext(LiveContext);
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => context?.subscribe((type, data) => latest.current(type, data)), [context]);
}
