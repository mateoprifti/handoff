// SPEC §4.4: the first message of a task's agent session.

export interface PromptInput {
  project: { name: string; agentInstructions: string };
  task: { title: string; description: string; acceptanceCriteria: string };
  qa: { question: string; answer: string | null }[];
  comments: { author: string; body: string }[];
  /** Files the requester attached; `path` is readable by the agent. */
  attachments?: { name: string; path: string }[];
  /** Plan runs produce a plan for approval and change nothing. Defaults to build. */
  mode?: 'build' | 'plan';
  /** Whether this run has the Handoff MCP tools (ask_user, report_progress, get_task). */
  tools: boolean;
}

function section(heading: string, body: string): string[] {
  return body.trim() === '' ? [] : [`## ${heading}\n${body.trim()}`];
}

export function buildPrompt(input: PromptInput): string {
  const answered = input.qa.filter((item) => item.answer !== null);

  const planning = input.mode === 'plan';
  const rules = [
    'Work only in this directory. It is a git worktree on its own branch, made for this task.',
    planning
      ? 'This run is for planning only. Read whatever you need, but do not change any files and do not commit.'
      : 'Commit your work with clear messages. Do not push; pushing and opening the pull request is done for you.',
    'Never deploy, and never touch production systems or credentials.',
    ...(input.tools
      ? [
          'Call `report_progress` at each milestone with one plain-language sentence. The person who asked for this task is not technical and sees only these lines.',
          'When a requirement is ambiguous, call `ask_user` instead of guessing, then stop and end your turn. You will be resumed with the answer.',
        ]
      : [
          'When a requirement is ambiguous, choose the most reasonable reading and state the assumption in your final message.',
        ]),
    planning
      ? 'Your final message is the plan, and it is shown to the person who asked for this task so they can approve it. They are not technical. Write a short numbered list of what you will do and what they will see when it is done. No file names, branch names or commands, and do not mention plan mode or approval: they already have an approve button.'
      : 'Your final message is shown to the person who asked for this task, and they are not technical. Write two to four short sentences: what is different now from their point of view, and what they should look at to check it. No file names, branch names, commit ids or commands.',
  ];

  return [
    `You are working on a task for the project "${input.project.name}".`,
    ...section('Project instructions', input.project.agentInstructions),
    `## Task\n${input.task.title.trim()}`,
    ...section('Description', input.task.description),
    ...section('Acceptance criteria', input.task.acceptanceCriteria),
    ...section(
      'Questions already answered',
      answered.map((item) => `Q: ${item.question}\nA: ${item.answer}`).join('\n\n'),
    ),
    ...section('Comments', input.comments.map((c) => `${c.author}: ${c.body}`).join('\n')),
    ...section(
      'Attachments (read these files)',
      (input.attachments ?? []).map((a) => `- ${a.name}: ${a.path}`).join('\n'),
    ),
    `## Rules\n${rules.map((rule) => `- ${rule}`).join('\n')}`,
  ].join('\n\n');
}
