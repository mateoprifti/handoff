import type { BoardColumn } from '@handoff/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Inbox, LayoutGrid, LogOut, Menu, Plus, Search, Settings as SettingsIcon, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Board, BoardSkeleton } from './components/Board';
import { Login } from './components/Login';
import { NewTask } from './components/NewTask';
import { Settings } from './components/Settings';
import { TaskView } from './components/TaskView';
import { Avatar, Button, EmptyState, IconButton, Logo, Pill, Problem, useToast } from './components/ui';
import { ApiFailure, api, type Me, type Project, type Task } from './lib/api';
import { upsertTask } from './lib/board';
import { needsYouCount } from './lib/copy';
import { LiveProvider, RECONNECTED, useLive } from './lib/live';
import { useRoute, type Route } from './lib/route';

const LAST_PROJECT = 'handoff.project';

function remembered(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT);
  } catch {
    return null;
  }
}

export function App() {
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false });

  if (me.isPending) return null;
  if (me.error) {
    if (me.error instanceof ApiFailure && me.error.status === 401) {
      return <Login onLogin={(user) => queryClient.setQueryData(['me'], user)} />;
    }
    return (
      <main className="mx-auto max-w-md space-y-4 px-5 py-16">
        <Problem>{me.error.message}</Problem>
        <Button onClick={() => me.refetch()}>Try again</Button>
      </main>
    );
  }
  return <Home me={me.data} />;
}

/** Navigation: projects, settings, and who is logged in. A column on wide screens, a drawer on phones. */
function Sidebar({
  me,
  projects,
  current,
  route,
  go,
  pick,
  logout,
  onNavigate,
}: {
  me: Me;
  projects: Project[];
  current: Project | null;
  route: Route;
  go: (route: Route) => void;
  pick: (id: string) => void;
  logout: () => void;
  onNavigate?: () => void;
}) {
  const item = (active: boolean) =>
    `flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm transition-colors ${
      active ? 'bg-accent-soft font-medium text-accent-strong' : 'text-ink-2 hover:bg-sunken hover:text-ink'
    }`;
  return (
    <div className="flex h-full flex-col">
      <button type="button" onClick={() => (go({ page: 'board', taskId: null }), onNavigate?.())} className="flex h-14 items-center gap-2.5 px-4 text-[15px] font-semibold tracking-tight">
        <Logo />
        Handoff
      </button>
      <nav aria-label="Projects" className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-2">
        <p className="mb-1 px-2.5 text-xs font-medium text-ink-3">Projects</p>
        {projects.length === 0 && <p className="px-2.5 py-1 text-[13px] text-ink-3">None yet</p>}
        {projects.map((project) => (
          <button
            key={project.id}
            type="button"
            aria-current={route.page === 'board' && current?.id === project.id ? 'page' : undefined}
            onClick={() => (pick(project.id), onNavigate?.())}
            className={item(route.page === 'board' && current?.id === project.id)}
          >
            <Avatar name={project.name} size="sm" square />
            <span className="truncate">{project.name}</span>
          </button>
        ))}
      </nav>
      <div className="space-y-0.5 border-t border-line p-2.5">
        {me.role === 'dev' && (
          <button type="button" onClick={() => (go({ page: 'settings' }), onNavigate?.())} className={item(route.page === 'settings')}>
            <SettingsIcon className="size-4" aria-hidden="true" />
            Settings
          </button>
        )}
        <div className="flex items-center gap-2.5 rounded-lg px-2.5 py-2">
          <Avatar name={me.name} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{me.name}</p>
            <p className="truncate text-xs text-ink-3">{me.email}</p>
          </div>
          <IconButton label="Log out" onClick={logout}>
            <LogOut className="size-4" />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

function Home({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [route, go] = useRoute();
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const [projectId, setProjectId] = useState<string | null>(remembered);
  const [adding, setAdding] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [search, setSearch] = useState('');

  const openTaskId = route.page === 'board' ? route.taskId : null;
  // A link straight to a task (e.g. from a notification) decides which project is shown.
  const linked = useQuery({ queryKey: ['task', openTaskId], queryFn: () => api.task(openTaskId!), enabled: openTaskId !== null, retry: false });

  const known = projects.data ?? [];
  const project =
    known.find((p) => p.id === (linked.data?.task.projectId ?? projectId)) ?? known.find((p) => p.id === projectId) ?? known[0] ?? null;

  useEffect(() => {
    if (!project) return;
    try {
      localStorage.setItem(LAST_PROJECT, project.id);
    } catch {
      // private browsing: the choice just is not remembered
    }
  }, [project]);

  const tasksKey = ['tasks', project?.id];
  const tasks = useQuery({ queryKey: tasksKey, queryFn: () => api.tasks(project!.id), enabled: !!project });
  const needsYou = needsYouCount(tasks.data ?? []);
  const query = search.trim().toLowerCase();
  const shown = query ? (tasks.data ?? []).filter((task) => task.title.toLowerCase().includes(query) || `#${task.id}` === query) : tasks.data;

  async function move(task: Task, column: BoardColumn, index: number) {
    try {
      const moved = await api.moveTask(task.id, column, index);
      queryClient.setQueryData<Task[]>(tasksKey, (list) => upsertTask(list, moved));
    } catch (error) {
      toast('error', (error as Error).message);
    }
    void queryClient.invalidateQueries({ queryKey: ['tasks'] });
  }

  async function logout() {
    await api.logout().catch(() => {});
    queryClient.clear();
    window.location.assign('/');
  }

  const pick = (id: string) => {
    setProjectId(id);
    setSearch('');
    go({ page: 'board', taskId: null });
  };
  const sidebar = (onNavigate?: () => void) => (
    <Sidebar me={me} projects={known} current={project} route={route} go={go} pick={pick} logout={logout} onNavigate={onNavigate} />
  );

  return (
    <LiveProvider projectId={project?.id ?? null} taskId={openTaskId}>
      {project && <BoardSync projectId={project.id} />}
      <div className="flex min-h-dvh">
        <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 border-r border-line bg-surface lg:block">{sidebar()}</aside>

        {menuOpen && (
          <div className="overlay-in fixed inset-0 z-40 bg-ink/40 lg:hidden" onMouseDown={(e) => e.target === e.currentTarget && setMenuOpen(false)}>
            <aside className="h-dvh w-72 max-w-[85vw] bg-surface shadow-overlay">
              <IconButton label="Close menu" onClick={() => setMenuOpen(false)} className="absolute top-2.5 left-[min(17rem,calc(85vw-1rem))]">
                <X className="size-5 text-white" />
              </IconButton>
              {sidebar(() => setMenuOpen(false))}
            </aside>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-14 items-center gap-2 border-b border-line bg-surface px-2 lg:hidden">
            <IconButton label="Open menu" onClick={() => setMenuOpen(true)}>
              <Menu className="size-5" />
            </IconButton>
            <Logo className="size-6" />
            <span className="truncate text-[15px] font-semibold">{route.page === 'settings' ? 'Settings' : (project?.name ?? 'Handoff')}</span>
          </div>

          {route.page === 'settings' && me.role === 'dev' ? (
            <Settings onProjectCreated={(created) => pick(created.id)} />
          ) : !project ? (
            projects.isSuccess && (
              <EmptyState
                icon={<LayoutGrid className="size-6" />}
                title="No projects yet"
                action={
                  me.role === 'dev' && (
                    <Button variant="primary" onClick={() => go({ page: 'settings' })} icon={<Plus className="size-4" aria-hidden="true" />}>
                      Add a project
                    </Button>
                  )
                }
              >
                {me.role === 'dev' ? 'Point Handoff at a codebase and you can start handing tasks to it.' : 'Ask the person who runs Handoff to add you to a project.'}
              </EmptyState>
            )
          ) : (
            <>
              <header className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 pt-5 pb-4 lg:px-8 lg:pt-7">
                <div className="min-w-0 flex-1">
                  <h1 className="hidden truncate text-2xl font-semibold tracking-tight lg:block">{project.name}</h1>
                  {tasks.data && (
                    <p className="flex items-center gap-2 text-sm text-ink-2 lg:mt-1">
                      {needsYou > 0 ? (
                        <Pill tone="amber">
                          {needsYou} {needsYou === 1 ? 'task needs' : 'tasks need'} you
                        </Pill>
                      ) : tasks.data.length > 0 ? (
                        'Nothing needs you right now.'
                      ) : null}
                    </p>
                  )}
                </div>
                {tasks.data && tasks.data.length > 0 && (
                  <label className="relative order-last w-full sm:order-none sm:w-56">
                    <span className="sr-only">Search tasks</span>
                    <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden="true" />
                    <input
                      type="search"
                      value={search}
                      placeholder="Search tasks"
                      onChange={(e) => setSearch(e.target.value)}
                      className="h-10 w-full rounded-lg border border-line-strong bg-surface pr-3 pl-9 text-base shadow-card sm:text-sm placeholder:text-ink-3 focus:border-accent focus:ring-3 focus:ring-accent/15 focus:outline-none"
                    />
                  </label>
                )}
                <Button
                  variant="primary"
                  size="lg"
                  onClick={() => setAdding(true)}
                  icon={<Plus className="size-5" aria-hidden="true" />}
                  className="fixed right-4 bottom-5 z-30 rounded-full shadow-raised lg:static lg:h-10 lg:rounded-lg lg:px-4 lg:text-sm lg:shadow-card"
                >
                  New task
                </Button>
              </header>

              {tasks.error && (
                <div className="px-4 pb-3 lg:px-8">
                  <Problem>{tasks.error.message}</Problem>
                </div>
              )}
              {tasks.isPending && <BoardSkeleton />}
              {tasks.data?.length === 0 && (
                <EmptyState
                  icon={<Inbox className="size-6" />}
                  title="Hand over your first task"
                  action={
                    <Button variant="primary" onClick={() => setAdding(true)} icon={<Plus className="size-4" aria-hidden="true" />}>
                      Write a task
                    </Button>
                  }
                >
                  Describe what you need in your own words. It gets built, and comes back here for you to check.
                </EmptyState>
              )}
              {shown && tasks.data && tasks.data.length > 0 && (
                <>
                  {query && shown.length === 0 && <p className="px-4 pb-3 text-sm text-ink-2 lg:px-8">No task matches “{search.trim()}”.</p>}
                  <Board key={project.id} tasks={shown} onOpen={(id) => go({ page: 'board', taskId: id })} onMove={move} />
                </>
              )}
            </>
          )}
        </div>
      </div>

      {adding && project && (
        <NewTask
          projectId={project.id}
          onClose={() => setAdding(false)}
          onCreated={(task) => {
            setAdding(false);
            queryClient.setQueryData<Task[]>(tasksKey, (list) => upsertTask(list, task));
            toast('success', task.status === 'queued' ? 'Started. You will see updates on the card.' : 'Saved in To do.');
          }}
        />
      )}

      {openTaskId !== null && <TaskView key={openTaskId} taskId={openTaskId} me={me} onClose={() => go({ page: 'board', taskId: null })} />}
    </LiveProvider>
  );
}

/** Keeps the cached board in step with the server: changes arrive live, gaps are refetched. */
function BoardSync({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  useLive((type, data) => {
    if (type === 'task.updated') {
      queryClient.setQueryData<Task[]>(['tasks', projectId], (list) => upsertTask(list, data as Task, projectId));
    } else if (type === RECONNECTED) {
      void queryClient.invalidateQueries();
    }
  });
  return null;
}
