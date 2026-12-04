import { describe, expect, it } from 'vitest';
import { buildPrompt } from './prompt';

const base = {
  project: { name: 'Shop', agentInstructions: 'Use pnpm. Tests live in tests/.' },
  task: {
    title: 'Fix the login button',
    description: 'It does nothing on mobile.',
    acceptanceCriteria: 'Tapping it logs me in.',
  },
  qa: [],
  comments: [],
  tools: false,
};

describe('buildPrompt', () => {
  it('contains the project instructions and the task as written', () => {
    const prompt = buildPrompt(base);
    expect(prompt).toContain('Use pnpm. Tests live in tests/.');
    expect(prompt).toContain('Fix the login button');
    expect(prompt).toContain('It does nothing on mobile.');
    expect(prompt).toContain('Tapping it logs me in.');
  });

  it('always states the hard rules', () => {
    const prompt = buildPrompt(base);
    expect(prompt).toMatch(/only in this directory/i);
    expect(prompt).toMatch(/commit/i);
    expect(prompt).toMatch(/never deploy/i);
    expect(prompt).toMatch(/do not push/i);
  });

  it('asks for a final summary a non-technical person can read', () => {
    const prompt = buildPrompt(base);
    expect(prompt).toMatch(/not technical/i);
    expect(prompt).toMatch(/no file names, branch names, commit ids/i);
  });

  it('in plan mode asks for a plan the requester can approve, and forbids changes', () => {
    const prompt = buildPrompt({ ...base, mode: 'plan' });
    expect(prompt).toMatch(/do not change any files/i);
    expect(prompt).toMatch(/your final message is the plan/i);
    expect(prompt).toMatch(/do not mention plan mode/i);
    expect(prompt).not.toMatch(/Commit your work/);
    expect(buildPrompt(base)).toMatch(/Commit your work/);
  });

  it('leaves out sections that are empty', () => {
    const prompt = buildPrompt({
      ...base,
      project: { name: 'Shop', agentInstructions: '  ' },
      task: { ...base.task, description: '', acceptanceCriteria: '' },
    });
    expect(prompt).not.toMatch(/Project instructions/);
    expect(prompt).not.toMatch(/Acceptance criteria/);
    expect(prompt).not.toMatch(/Questions already answered/);
    expect(prompt).not.toMatch(/Comments/);
  });

  it('includes answered questions and skips unanswered ones', () => {
    const prompt = buildPrompt({
      ...base,
      qa: [
        { question: 'Which colour?', answer: 'Blue' },
        { question: 'Which font?', answer: null },
      ],
    });
    expect(prompt).toContain('Which colour?');
    expect(prompt).toContain('Blue');
    expect(prompt).not.toContain('Which font?');
  });

  it('includes comments with their author', () => {
    const prompt = buildPrompt({ ...base, comments: [{ author: 'Ana', body: 'Also check tablets.' }] });
    expect(prompt).toContain('Ana: Also check tablets.');
  });

  it('mentions the handoff tools only when the run has them', () => {
    expect(buildPrompt(base)).not.toMatch(/ask_user|report_progress/);
    const withTools = buildPrompt({ ...base, tools: true });
    expect(withTools).toMatch(/report_progress/);
    expect(withTools).toMatch(/ask_user/);
  });

  it('without the tools, tells the agent how to handle ambiguity anyway', () => {
    expect(buildPrompt(base)).toMatch(/state the assumption/i);
  });
});
