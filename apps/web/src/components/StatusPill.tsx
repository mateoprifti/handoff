import type { TaskStatus } from '@handoff/shared';
import { AlertTriangle, Check, Circle, Clock, Eye, ListChecks, Loader2, MessageCircleQuestion } from 'lucide-react';
import { statusBadge } from '../lib/copy';
import { Pill } from './ui';

const ICON: Record<TaskStatus, typeof Check> = {
  backlog: Circle,
  queued: Clock,
  running: Loader2,
  needs_input: MessageCircleQuestion,
  plan_review: ListChecks,
  review: Eye,
  failed: AlertTriangle,
  done: Check,
};

export function StatusPill({ status }: { status: TaskStatus }) {
  const { label, tone } = statusBadge(status);
  const Icon = ICON[status];
  return (
    <Pill tone={tone} icon={<Icon className={`size-3 ${status === 'running' ? 'animate-spin' : ''}`} aria-hidden="true" />}>
      {label}
    </Pill>
  );
}
