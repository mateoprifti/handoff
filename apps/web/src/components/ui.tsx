import { AlertCircle, CheckCircle2, Loader2, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';

// ---------- buttons ----------

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANT: Record<Variant, string> = {
  primary: 'bg-accent text-white shadow-card hover:bg-accent-strong',
  secondary: 'bg-surface text-ink border border-line-strong shadow-card hover:bg-sunken',
  ghost: 'text-ink-2 hover:bg-sunken hover:text-ink',
  danger: 'bg-surface text-red-ink border border-line-strong shadow-card hover:bg-red-soft hover:border-red/40',
};

const SIZE = {
  sm: 'h-8 px-3 text-[13px] gap-1.5 rounded-lg',
  md: 'h-10 px-4 text-sm gap-2 rounded-lg',
  lg: 'h-12 px-5 text-[15px] gap-2 rounded-xl',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  busy = false,
  icon,
  className = '',
  children,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: keyof typeof SIZE;
  /** Shows a spinner and blocks clicks while something is in flight. */
  busy?: boolean;
  icon?: ReactNode;
}) {
  return (
    <button
      type="button"
      {...props}
      disabled={disabled || busy}
      className={`inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap transition-colors disabled:opacity-55 ${SIZE[size]} ${VARIANT[variant]} ${className}`}
    >
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={`inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-sunken hover:text-ink ${className}`}
    >
      {children}
    </button>
  );
}

// ---------- form fields ----------

const CONTROL =
  'w-full rounded-lg border bg-surface px-3 text-base text-ink sm:text-[15px] shadow-card transition-colors placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-3 focus:ring-accent/15 disabled:bg-sunken disabled:text-ink-3';
const border = (invalid?: boolean) => (invalid ? 'border-red' : 'border-line-strong');

const FieldContext = createContext<{ id: string; invalid: boolean; describedBy?: string }>({ id: '', invalid: false });

/** A label, its control, a hint, and the problem with this field if there is one. */
export function Field({
  label,
  hint,
  error,
  optional = false,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const noteId = `${id}-note`;
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 flex items-baseline gap-2 text-sm font-medium text-ink">
        {label}
        {optional && <span className="text-xs font-normal text-ink-3">Optional</span>}
      </label>
      <FieldContext.Provider value={{ id, invalid: !!error, describedBy: error || hint ? noteId : undefined }}>
        {children}
      </FieldContext.Provider>
      {error ? (
        <p id={noteId} role="alert" className="mt-1.5 flex items-start gap-1.5 text-[13px] text-red-ink">
          <AlertCircle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      ) : (
        hint && (
          <p id={noteId} className="mt-1.5 text-[13px] leading-snug text-ink-3">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

function useControl() {
  const field = useContext(FieldContext);
  return {
    id: field.id || undefined,
    'aria-invalid': field.invalid || undefined,
    'aria-describedby': field.describedBy,
    invalid: field.invalid,
  };
}

export function Input({ className = '', ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  const { invalid, ...aria } = useControl();
  return <input {...aria} {...props} className={`${CONTROL} h-10 ${border(invalid)} ${className}`} />;
}

export function Textarea({ className = '', ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { invalid, ...aria } = useControl();
  return <textarea rows={4} {...aria} {...props} className={`${CONTROL} resize-y py-2.5 leading-relaxed ${border(invalid)} ${className}`} />;
}

export function Select({ className = '', ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  const { invalid, ...aria } = useControl();
  return <select {...aria} {...props} className={`${CONTROL} h-10 ${border(invalid)} ${className}`} />;
}

/** A problem that is not about one field: what went wrong, and what to do. */
export function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="flex items-start gap-2 rounded-lg border border-red/25 bg-red-soft px-3 py-2.5 text-sm text-red-ink">
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="[overflow-wrap:anywhere]">{children}</span>
    </p>
  );
}

// ---------- small display pieces ----------

const TONES = {
  gray: 'bg-sunken text-ink-2',
  amber: 'bg-amber-soft text-amber-ink',
  green: 'bg-green-soft text-green-ink',
  blue: 'bg-blue-soft text-blue-ink',
  red: 'bg-red-soft text-red-ink',
  accent: 'bg-accent-soft text-accent-strong',
};
export type Tone = keyof typeof TONES;

export function Pill({ tone = 'gray', icon, children }: { tone?: Tone; icon?: ReactNode; children: ReactNode }) {
  return (
    <span className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap ${TONES[tone]}`}>
      {icon}
      {children}
    </span>
  );
}

const AVATAR_TONES = ['bg-accent-soft text-accent-strong', 'bg-green-soft text-green-ink', 'bg-amber-soft text-amber-ink', 'bg-blue-soft text-blue-ink', 'bg-red-soft text-red-ink'];

/** Initials on a colour that stays the same for the same name. */
export function Avatar({ name, size = 'md', square = false }: { name: string; size?: 'sm' | 'md'; square?: boolean }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((word) => word[0]?.toUpperCase() ?? '').join('') || '?';
  const tone = AVATAR_TONES[[...name].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % AVATAR_TONES.length];
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center font-semibold ${square ? 'rounded-lg' : 'rounded-full'} ${
        size === 'sm' ? 'size-6 text-[10px]' : 'size-8 text-xs'
      } ${tone}`}
    >
      {initials}
    </span>
  );
}

export function Logo({ className = 'size-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="var(--color-accent)" />
      <path d="M9 12.5h9.5m0 0-3.2-3.2m3.2 3.2-3.2 3.2" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M23 19.5h-9.5m0 0 3.2-3.2m-3.2 3.2 3.2 3.2" stroke="#fff" strokeOpacity=".7" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}

export function EmptyState({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-16 text-center">
      <span className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">{icon}</span>
      <p className="text-base font-semibold">{title}</p>
      {children && <p className="mt-1.5 text-sm leading-relaxed text-ink-2">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

// ---------- overlays ----------

function useOverlay(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    ref.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);
  return ref;
}

/** A centred dialog on a wide screen; a full-height sheet on a phone. */
export function Modal({
  title,
  description,
  onClose,
  children,
  footer,
  size = 'md',
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'md' | 'lg';
}) {
  const ref = useOverlay(onClose);
  return (
    <div
      className="overlay-in fixed inset-0 z-50 flex items-end justify-center bg-ink/45 backdrop-blur-[2px] sm:items-center sm:p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`dialog-in flex max-h-dvh w-full flex-col bg-surface shadow-overlay outline-none sm:max-h-[min(88dvh,820px)] sm:rounded-2xl ${
          size === 'lg' ? 'sm:max-w-2xl' : 'sm:max-w-xl'
        } h-dvh sm:h-auto`}
      >
        <header className="flex items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
            {description && <p className="mt-0.5 text-sm text-ink-2">{description}</p>}
          </div>
          <IconButton label="Close" onClick={onClose} className="-mt-1 -mr-2">
            <X className="size-5" />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</div>
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-canvas/60 px-5 py-3.5 sm:rounded-b-2xl">{footer}</footer>}
      </div>
    </div>
  );
}

/** A panel that slides in from the right and keeps the page behind it in view. */
export function SlideOver({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useOverlay(onClose);
  return (
    <div className="overlay-in fixed inset-0 z-40 flex justify-end bg-ink/35 backdrop-blur-[1px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`panel-in flex h-dvh w-full flex-col bg-canvas shadow-overlay outline-none ${wide ? 'sm:max-w-[760px]' : 'sm:max-w-[640px]'}`}
      >
        {children}
      </div>
    </div>
  );
}

// ---------- toasts ----------

interface Toast {
  id: number;
  kind: 'success' | 'error';
  text: string;
}
const ToastContext = createContext<(kind: Toast['kind'], text: string) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = next.current++;
    setToasts((list) => [...list.slice(-2), { id, kind, text }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), kind === 'error' ? 7000 : 4000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center gap-2 p-4 sm:items-end sm:p-6">
        {toasts.map((toast) => (
          <p
            key={toast.id}
            role={toast.kind === 'error' ? 'alert' : 'status'}
            className="toast-in pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-xl border border-line bg-surface px-4 py-3 text-sm shadow-raised"
          >
            {toast.kind === 'error' ? (
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-red" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green" aria-hidden="true" />
            )}
            <span className="[overflow-wrap:anywhere]">{toast.text}</span>
          </p>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
