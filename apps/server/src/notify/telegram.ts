import type { TaskStatus } from '@handoff/shared';

// SPEC §9: tell the requester when a task needs them. Plain language, one link.

export interface Notification {
  task: { id: number; title: string };
  status: TaskStatus;
  /** The state-machine event that led here, e.g. `cancel`. */
  event: string;
  /** The requester's own Telegram chat, if they have one. */
  chatId: string | null;
}

export type Notifier = (notification: Notification) => Promise<void>;

const MESSAGES: Partial<Record<TaskStatus, string>> = {
  needs_input: '❓ The agent has a question for you',
  plan_review: '📝 A plan is ready for you to look at',
  review: '✅ Ready for you to check',
  failed: '⚠️ Something went wrong — open it to try again',
};

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Returns null when Telegram is not configured. The notifier itself never throws. */
export function createTelegramNotifier(config: {
  botToken: string | undefined;
  defaultChatId: string | undefined;
  publicUrl: string;
  fetch?: typeof fetch;
}): Notifier | null {
  if (!config.botToken) return null;
  const send = config.fetch ?? fetch;
  const base = config.publicUrl.replace(/\/+$/, '');

  return async ({ task, status, event, chatId }) => {
    const message = MESSAGES[status];
    const to = chatId ?? config.defaultChatId;
    if (!message || !to) return;
    if (status === 'failed' && event === 'cancel') return; // they did that themselves

    try {
      const res = await send(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: to,
          parse_mode: 'HTML',
          text: `<b>${escapeHtml(task.title)}</b>\n${message}\n${base}/task/${task.id}`,
          link_preview_options: { is_disabled: true },
        }),
      });
      if (!res.ok) console.error(`telegram: sendMessage answered ${res.status}`);
    } catch (error) {
      console.error('telegram: could not send:', (error as Error).message);
    }
  };
}
