import { ImagePlus, Play, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, fieldErrors, type Task } from '../lib/api';
import { Button, Field, Input, Modal, Problem, Textarea } from './ui';

const FORM_ID = 'new-task-form';

/** Writing a task: say what you need, optionally add pictures, start it or keep it for later. */
export function NewTask({ projectId, onClose, onCreated }: { projectId: string; onClose: () => void; onCreated: (task: Task) => void }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [criteria, setCriteria] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<'start' | 'save' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  async function submit(start: boolean) {
    setFields({});
    setProblem(null);
    if (!title.trim()) {
      setFields({ title: 'Give the task a short name first.' });
      return;
    }
    setBusy(start ? 'start' : 'save');
    try {
      let task = await api.createTask(projectId, { title, description, acceptanceCriteria: criteria });
      for (const file of files) await api.attach(task.id, file);
      if (start) task = await api.act(task.id, 'start');
      onCreated(task);
    } catch (error) {
      const byField = fieldErrors(error);
      setFields(byField);
      if (Object.keys(byField).length === 0) setProblem((error as Error).message);
      setBusy(null);
    }
  }

  return (
    <Modal
      title="New task"
      description="Describe what you need in your own words. No technical detail required."
      onClose={onClose}
      footer={
        <>
          <Button onClick={() => void submit(false)} busy={busy === 'save'} disabled={busy !== null}>
            Save for later
          </Button>
          <Button type="submit" form={FORM_ID} variant="primary" busy={busy === 'start'} disabled={busy !== null} icon={<Play className="size-4" aria-hidden="true" />}>
            Start now
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className="space-y-5"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void submit(true);
        }}
      >
        <Field label="What do you need?" error={fields.title}>
          <Input autoFocus value={title} maxLength={200} placeholder="Make the login button work on phones" onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Tell us more" optional error={fields.description} hint="Explain it the way you would to a colleague. More detail means fewer questions later.">
          <Textarea rows={6} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="How will you know it is done?" optional error={fields.acceptanceCriteria} hint="For example: “I can log in from my phone.”">
          <Textarea rows={2} value={criteria} onChange={(e) => setCriteria(e.target.value)} />
        </Field>

        <div>
          <p className="mb-1.5 flex items-baseline gap-2 text-sm font-medium">
            Pictures or files <span className="text-xs font-normal text-ink-3">Optional</span>
          </p>
          <label className="flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-dashed border-line-strong bg-canvas px-4 py-6 text-center transition-colors hover:border-accent hover:bg-accent-soft/50">
            <ImagePlus className="size-5 text-ink-3" aria-hidden="true" />
            <span className="text-sm font-medium">Add screenshots or files</span>
            <span className="text-[13px] text-ink-3">A screenshot often says more than a paragraph. Up to 10 MB each.</span>
            <input
              type="file"
              multiple
              className="sr-only"
              onChange={(e) => {
                const picked = [...(e.target.files ?? [])];
                e.target.value = '';
                setFiles((list) => [...list, ...picked]);
              }}
            />
          </label>
          {files.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm">
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  <span className="text-xs text-ink-3">{Math.max(1, Math.round(file.size / 1024))} KB</span>
                  <button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles((list) => list.filter((_, i) => i !== index))} className="rounded p-1 text-ink-3 hover:bg-sunken hover:text-ink">
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <Problem>{problem}</Problem>
      </form>
    </Modal>
  );
}
