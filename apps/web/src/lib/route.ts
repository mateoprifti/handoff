import { useCallback, useEffect, useState } from 'react';

// Three places: the board, one task open on top of it, and settings.
export type Route = { page: 'board'; taskId: number | null } | { page: 'settings' };

export function parseRoute(pathname: string): Route {
  if (pathname === '/settings') return { page: 'settings' };
  const task = /^\/task\/([1-9]\d{0,8})$/.exec(pathname);
  return { page: 'board', taskId: task ? Number(task[1]) : null };
}

export function pathFor(route: Route): string {
  if (route.page === 'settings') return '/settings';
  return route.taskId === null ? '/' : `/task/${route.taskId}`;
}

export function useRoute(): [Route, (route: Route) => void] {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));
  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const go = useCallback((next: Route) => {
    const path = pathFor(next);
    if (path !== window.location.pathname) window.history.pushState(null, '', path);
    setRoute(next);
  }, []);
  return [route, go];
}
