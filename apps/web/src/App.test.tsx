import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { ToastProvider } from './components/ui';

type Routes = Record<string, (init?: RequestInit) => { status?: number; body: unknown }>;

/** Renders the app against a fake server: `"METHOD /path"` → response. */
function renderApp(routes: Routes) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input).replace(/^\/api/, '')}`;
    calls.push(key);
    const route = routes[key];
    const { status = 200, body } = route ? route(init) : { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return calls;
}

const me = { id: 'u1', email: 'ana@example.com', name: 'Ana', role: 'requester' };
const project = { id: 'p1', slug: 'shop', name: 'Shop' };
const task = (over: object) => ({
  id: 1, projectId: 'p1', createdBy: 'u1', title: 'Fix login', description: '', acceptanceCriteria: '',
  status: 'backlog', priority: 0, position: 0, agentOverride: null, modelOverride: null, mode: 'build',
  branch: null, prUrl: null, previewUrl: null, latestProgress: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});
const detail = (over: object, extra: object = {}) => ({
  task: task(over), comments: [], questions: [], history: [], progress: [], attachments: [], summary: null, failure: null, notes: [], ...extra,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('App', () => {
  it('shows the login form to someone who is not logged in, and the board after logging in', async () => {
    let loggedIn = false;
    renderApp({
      'GET /me': () => (loggedIn ? { body: me } : { status: 401, body: { error: { code: 'unauthorized', message: 'Please log in' } } }),
      'POST /auth/login': () => ((loggedIn = true), { body: me }),
      'GET /projects': () => ({ body: [project] }),
      'GET /projects/p1/tasks': () => ({ body: [task({})] }),
    });
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'ana@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect(await screen.findByText('Fix login')).toBeDefined();
    expect(screen.getByRole('button', { name: 'New task' })).toBeDefined();
  });

  it('a wrong password shows the server message and stays on the form', async () => {
    renderApp({
      'GET /me': () => ({ status: 401, body: { error: { code: 'unauthorized', message: 'Please log in' } } }),
      'POST /auth/login': () => ({ status: 401, body: { error: { code: 'unauthorized', message: 'Wrong email or password' } } }),
    });
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'ana@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Wrong email or password');
    expect(screen.getByRole('button', { name: 'Log in' })).toBeDefined();
  });

  it('with the person check on, waits for it, sends its token, and runs it again after a failed try', async () => {
    let solve: ((token: string) => void) | null = null;
    const resets: string[] = [];
    window.turnstile = {
      render: (_el, options) => {
        expect(options.sitekey).toBe('site-key-123');
        solve = options.callback;
        return 'widget-1';
      },
      reset: (id) => void resets.push(id),
      remove: () => {},
    };
    const sent: unknown[] = [];
    renderApp({
      'GET /me': () => ({ status: 401, body: { error: { code: 'unauthorized', message: 'Please log in' } } }),
      'GET /auth/config': () => ({ body: { turnstileSiteKey: 'site-key-123' } }),
      'POST /auth/login': (init) => (
        sent.push(JSON.parse(String(init?.body))),
        { status: 401, body: { error: { code: 'unauthorized', message: 'Wrong email or password' } } }
      ),
    });
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'ana@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'nope' } });

    // Before the check is done, nothing is sent.
    await waitFor(() => expect(solve).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/checking that you are a person/);
    expect(sent).toHaveLength(0);

    act(() => solve!('token-1'));
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(sent).toEqual([{ email: 'ana@example.com', password: 'nope', turnstileToken: 'token-1' }]));
    expect((await screen.findByText('Wrong email or password')).textContent).toBe('Wrong email or password');
    await waitFor(() => expect(resets).toEqual(['widget-1']));
    delete window.turnstile;
  });

  it('a requester sees plain column names and no settings', async () => {
    renderApp({
      'GET /me': () => ({ body: me }),
      'GET /projects': () => ({ body: [project] }),
      'GET /projects/p1/tasks': () => ({ body: [task({ status: 'review' })] }),
    });
    for (const name of ['To do', 'In progress', 'Needs you', 'Ready to check', 'Done']) {
      expect(await screen.findByRole('region', { name })).toBeDefined();
    }
    expect(screen.getByText('1 task needs you')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
  });

  it('an empty project invites the first task instead of showing five empty columns', async () => {
    renderApp({
      'GET /me': () => ({ body: me }),
      'GET /projects': () => ({ body: [project] }),
      'GET /projects/p1/tasks': () => ({ body: [] }),
    });
    expect(await screen.findByText('Hand over your first task')).toBeDefined();
    expect(screen.queryByRole('region', { name: 'To do' })).toBeNull();
  });

  it('a new task without a name says so on the field, without calling the server', async () => {
    const calls = renderApp({
      'GET /me': () => ({ body: me }),
      'GET /projects': () => ({ body: [project] }),
      'GET /projects/p1/tasks': () => ({ body: [task({})] }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'New task' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start now' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Give the task a short name first.');
    expect(screen.getByLabelText('What do you need?').getAttribute('aria-invalid')).toBe('true');
    expect(calls.some((call) => call.startsWith('POST'))).toBe(false);
  });

  it('adding a project: a bad location is reported on that field, in the server\'s words', async () => {
    window.history.replaceState(null, '', '/settings');
    renderApp({
      'GET /me': () => ({ body: { ...me, role: 'dev' } }),
      'GET /projects': () => ({ body: [] }),
      'GET /users': () => ({ body: [] }),
      'GET /projects/suggestions': () => ({ body: { reposRoot: '/srv/repos', found: [{ path: '/srv/repos/shop', name: 'Shop', defaultBranch: 'main', commands: ['pnpm'], hasRemote: true }] } }),
      'POST /projects/inspect': () => ({ status: 400, body: { error: { code: 'invalid_input', message: 'That folder does not exist on the server.', details: [{ path: 'source', message: 'That folder does not exist on the server.' }] } } }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Add a project' }));
    expect(await screen.findByText('Found on this server')).toBeDefined();
    const where = screen.getByLabelText('Where is the code?');
    fireEvent.change(where, { target: { value: '/nope' } });
    expect((await screen.findByRole('alert', undefined, { timeout: 2000 })).textContent).toBe('That folder does not exist on the server.');
    expect(where.getAttribute('aria-invalid')).toBe('true');
  });

  it('adding a project: picking a found repository fills in the rest', async () => {
    window.history.replaceState(null, '', '/settings');
    let created: unknown;
    const repo = { path: '/srv/repos/shop', name: 'Shop', defaultBranch: 'main', commands: ['pnpm'], hasRemote: true };
    renderApp({
      'GET /me': () => ({ body: { ...me, role: 'dev' } }),
      'GET /projects': () => ({ body: [] }),
      'GET /users': () => ({ body: [] }),
      'GET /projects/suggestions': () => ({ body: { reposRoot: '/srv/repos', found: [repo] } }),
      'POST /projects/inspect': () => ({ body: { kind: 'folder', ...repo } }),
      'POST /projects': (init) => ((created = JSON.parse(String(init?.body))), { status: 201, body: { ...project, name: 'Shop' } }),
      'GET /projects/p1/tasks': () => ({ body: [] }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Add a project' }));
    fireEvent.click(await screen.findByRole('button', { name: /Shop.*Use this/ }));
    expect(await screen.findByText('Main branch: main', undefined, { timeout: 2000 })).toBeDefined();
    expect(screen.getByText('The agent may run: pnpm')).toBeDefined();
    expect((screen.getByLabelText('Project name') as HTMLInputElement).value).toBe('Shop');
    fireEvent.click(screen.getByRole('button', { name: 'Add project' }));
    await waitFor(() => expect(created).toMatchObject({ source: '/srv/repos/shop', name: 'Shop' }));
    expect(created).not.toHaveProperty('slug');
    expect(created).not.toHaveProperty('allowedCommands');
  });

  it('someone with no project is told what to do instead of seeing an empty board', async () => {
    renderApp({ 'GET /me': () => ({ body: me }), 'GET /projects': () => ({ body: [] }) });
    expect(await screen.findByText('Ask the person who runs Handoff to add you to a project.')).toBeDefined();
  });

  it('opening a task that has a question lets the requester answer with one tap', async () => {
    window.history.replaceState(null, '', '/task/1');
    const question = { id: 'q1', question: 'Which colour?', options: ['Blue', 'Red'], answer: null, answeredAt: null, createdAt: '2026-01-01T00:00:00Z' };
    const calls = renderApp({
      'GET /me': () => ({ body: me }),
      'GET /projects': () => ({ body: [project] }),
      'GET /projects/p1/tasks': () => ({ body: [task({ status: 'needs_input' })] }),
      'GET /tasks/1': () => ({ body: detail({ status: 'needs_input' }, { questions: [question] }) }),
      'POST /questions/q1/answer': (init) => ({ body: { question: { ...question, answer: JSON.parse(String(init?.body)).answer }, task: task({ status: 'queued' }) } }),
    });
    expect(await screen.findByText('Which colour?')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Blue' }));
    await waitFor(() => expect(calls).toContain('POST /questions/q1/answer'));
  });

  it('checking finished work: "Something is not right" asks what, and sends it back', async () => {
    window.history.replaceState(null, '', '/task/1');
    let sent: unknown;
    renderApp({
      'GET /me': () => ({ body: me }),
      'GET /projects': () => ({ body: [project] }),
      'GET /projects/p1/tasks': () => ({ body: [task({ status: 'review' })] }),
      'GET /tasks/1': () => ({ body: detail({ status: 'review', previewUrl: 'https://x.preview.example.com' }, { summary: 'The button works now.' }) }),
      'POST /tasks/1/request-changes': (init) => ((sent = JSON.parse(String(init?.body))), { body: task({ status: 'queued' }) }),
    });
    expect(await screen.findByText('The button works now.')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Open the preview' }).getAttribute('href')).toBe('https://x.preview.example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Something is not right' }));
    fireEvent.change(screen.getByLabelText('What should be different?'), { target: { value: 'Still grey' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send it back' }));
    await waitFor(() => expect(sent).toEqual({ message: 'Still grey' }));
  });

  it('a stopped task explains itself and offers to try again', async () => {
    window.history.replaceState(null, '', '/task/1');
    const calls = renderApp({
      'GET /me': () => ({ body: me }),
      'GET /projects': () => ({ body: [project] }),
      'GET /projects/p1/tasks': () => ({ body: [task({ status: 'failed' })] }),
      'GET /tasks/1': () => ({ body: detail({ status: 'failed' }, { failure: 'The agent stopped unexpectedly (exit code 1).' }) }),
      'POST /tasks/1/retry': () => ({ body: task({ status: 'queued' }) }),
    });
    expect(await screen.findByText('The agent stopped unexpectedly (exit code 1).')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(calls).toContain('POST /tasks/1/retry'));
  });

  it('requesters never see the developer panel; developers do', async () => {
    window.history.replaceState(null, '', '/task/1');
    const routes: Routes = {
      'GET /me': () => ({ body: me }),
      'GET /projects': () => ({ body: [project] }),
      'GET /projects/p1/tasks': () => ({ body: [task({})] }),
      'GET /tasks/1': () => ({ body: detail({}) }),
      'GET /tasks/1/runs': () => ({ body: [] }),
    };
    renderApp(routes);
    await screen.findByRole('button', { name: 'Start now' });
    expect(screen.queryByText('Developer')).toBeNull();

    cleanup();
    renderApp({ ...routes, 'GET /me': () => ({ body: { ...me, role: 'dev' } }) });
    expect(await screen.findByText('Developer')).toBeDefined();
  });
});
