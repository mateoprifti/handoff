import type {
  AgentId,
  ApiError,
  BoardColumn,
  CreateProjectInput,
  CreateTaskInput,
  CreateUserInput,
  TaskMode,
  TaskStatus,
  UpdateProjectInput,
  UpdateTaskInput,
  UpdateUserInput,
  UserRole,
} from '@handoff/shared';

// What the server sends (dates arrive as ISO strings).

export interface Me {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface Person extends Me {
  telegramChatId: string | null;
  projectIds: string[];
}

export interface Project {
  id: string;
  slug: string;
  name: string;
  repoPath: string;
  defaultBranch: string;
  worktreesRoot: string;
  defaultAgent: AgentId;
  defaultModel: string | null;
  agentInstructions: string;
  allowedCommands: string[];
  previewUrlPattern: string | null;
  setupCommand: string;
}

/** A repository on the server, as Handoff understands it. */
export interface RepoInfo {
  path: string;
  name: string;
  defaultBranch: string;
  commands: string[];
  setupCommand: string;
  hasRemote: boolean;
}

export type Inspected = ({ kind: 'folder' } & RepoInfo) | { kind: 'link'; name: string };

export interface Task {
  id: number;
  projectId: string;
  createdBy: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
  status: TaskStatus;
  priority: number;
  position: number;
  agentOverride: AgentId | null;
  modelOverride: string | null;
  mode: TaskMode;
  branch: string | null;
  prUrl: string | null;
  previewUrl: string | null;
  latestProgress: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Question {
  id: string;
  question: string;
  options: string[] | null;
  answer: string | null;
  answeredAt: string | null;
  createdAt: string;
}

export interface Comment {
  id: string;
  body: string;
  author: string;
  createdAt: string;
}

export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
  createdAt: string;
}

export interface TaskDetail {
  task: Task;
  comments: Comment[];
  questions: Question[];
  history: {
    event: string;
    fromStatus: TaskStatus;
    toStatus: TaskStatus;
    actor: string | null;
    detail: unknown;
    createdAt: string;
  }[];
  progress: { id: number; summary: string; createdAt: string }[];
  attachments: Attachment[];
  summary: string | null;
  failure: string | null;
  notes: string[];
  dev?: { worktreePath: string };
}

export interface Run {
  id: string;
  kind: 'start' | 'resume';
  agent: AgentId;
  sessionId: string | null;
  status: 'running' | 'finished' | 'failed' | 'cancelled';
  exitCode: number | null;
  startedAt: string;
  finishedAt: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: string | null;
}

export interface RunEvent {
  seq: number;
  type: string;
  payload: Record<string, unknown>;
}

/** An error the server explained. `message` is plain language and safe to show. */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** Problems the server reported for specific fields, by field name. Empty if there are none. */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiFailure) || !Array.isArray(error.details)) return {};
  const byField: Record<string, string> = {};
  for (const problem of error.details as { path?: unknown; message?: unknown }[]) {
    if (typeof problem?.path === 'string' && typeof problem.message === 'string' && !(problem.path in byField)) {
      byField[problem.path] = problem.message;
    }
  }
  return byField;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : undefined,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure(0, 'offline', 'Could not reach Handoff. Check your connection and try again.');
  }
  if (res.ok) return (await res.json()) as T;

  const payload = (await res.json().catch(() => null)) as ApiError | null;
  throw new ApiFailure(
    res.status,
    payload?.error.code ?? 'unknown',
    payload?.error.message ?? 'Something went wrong. Try again.',
    payload?.error.details,
  );
}

export const api = {
  me: () => request<Me>('GET', '/me'),
  authConfig: () => request<{ turnstileSiteKey: string | null }>('GET', '/auth/config'),
  login: (email: string, password: string, turnstileToken?: string) =>
    request<Me>('POST', '/auth/login', { email, password, ...(turnstileToken ? { turnstileToken } : {}) }),
  logout: () => request<{ ok: true }>('POST', '/auth/logout'),

  projects: () => request<Project[]>('GET', '/projects'),
  createProject: (input: Partial<CreateProjectInput> & { source: string }) => request<Project>('POST', '/projects', input),
  inspectSource: (source: string) => request<Inspected>('POST', '/projects/inspect', { source }),
  suggestions: () => request<{ reposRoot: string; found: RepoInfo[] }>('GET', '/projects/suggestions'),
  updateProject: (id: string, input: UpdateProjectInput) => request<Project>('PATCH', `/projects/${id}`, input),
  members: (id: string) => request<{ userIds: string[] }>('GET', `/projects/${id}/members`),
  setMembers: (id: string, userIds: string[]) =>
    request<{ userIds: string[] }>('PUT', `/projects/${id}/members`, { userIds }),

  tasks: (projectId: string) => request<Task[]>('GET', `/projects/${projectId}/tasks`),
  createTask: (projectId: string, input: Partial<CreateTaskInput>) =>
    request<Task>('POST', `/projects/${projectId}/tasks`, input),
  task: (id: number) => request<TaskDetail>('GET', `/tasks/${id}`),
  updateTask: (id: number, input: UpdateTaskInput) => request<Task>('PATCH', `/tasks/${id}`, input),
  moveTask: (id: number, column: BoardColumn, index: number) =>
    request<Task>('POST', `/tasks/${id}/move`, { column, index }),
  act: (id: number, action: 'start' | 'cancel' | 'retry' | 'approve') => request<Task>('POST', `/tasks/${id}/${action}`),
  requestChanges: (id: number, message?: string) =>
    request<Task>('POST', `/tasks/${id}/request-changes`, { message }),
  comment: (id: number, body: string) => request<Comment>('POST', `/tasks/${id}/comments`, { body }),
  answer: (questionId: string, answer: string) =>
    request<{ question: Question; task: Task }>('POST', `/questions/${questionId}/answer`, { answer }),
  attach: (id: number, file: File) => {
    const form = new FormData();
    form.set('file', file);
    return request<Attachment>('POST', `/tasks/${id}/attachments`, form);
  },
  removeAttachment: (id: string) => request<{ ok: true }>('DELETE', `/attachments/${id}`),

  runs: (taskId: number) => request<Run[]>('GET', `/tasks/${taskId}/runs`),
  runEvents: (runId: string) => request<RunEvent[]>('GET', `/runs/${runId}/events`),
  diff: (taskId: number) => request<{ diff: string; truncated: boolean }>('GET', `/tasks/${taskId}/diff`),

  people: () => request<Person[]>('GET', '/users'),
  createPerson: (input: Partial<CreateUserInput>) => request<Person>('POST', '/users', input),
  updatePerson: (id: string, input: UpdateUserInput) => request<Person>('PATCH', `/users/${id}`, input),
};
