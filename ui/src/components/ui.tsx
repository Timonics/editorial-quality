import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export function cn(...inputs: Parameters<typeof clsx>): string {
  return twMerge(clsx(...inputs));
}

/**
 * An id shown short (first `chars` characters) that copies the FULL value on click.
 * Falls back to a hidden textarea where the async clipboard API is unavailable (plain http, old browsers).
 */
export function CopyValue({ value, chars = 8, className }: { value: string; chars?: number; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const area = document.createElement('textarea');
      area.value = value;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={copied ? 'Copied' : `Copy ${value}`}
      className={cn('inline-flex items-center gap-1 rounded px-1 font-mono text-[11px] hover:bg-line/50 hover:text-ink', className)}
    >
      {value.slice(0, chars)}…
      {copied ? <Check size={11} className="text-accent" /> : <Copy size={11} />}
    </button>
  );
}

// ── Buttons ──────────────────────────────────────────────────────────────────

export function PrimaryButton({ className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white',
        'hover:bg-accent-strong disabled:opacity-50 disabled:pointer-events-none transition-colors',
        className,
      )}
    >
      {children}
    </button>
  );
}

export function GhostButton({ className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-3 py-1.5 text-xs font-medium text-ink-soft',
        'hover:border-ink-faint hover:text-ink disabled:opacity-50 disabled:pointer-events-none transition-colors',
        className,
      )}
    >
      {children}
    </button>
  );
}

export function DangerButton({ className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md border border-danger/40 bg-danger-wash px-3 py-1.5 text-xs font-medium text-danger',
        'hover:bg-danger hover:text-white disabled:opacity-50 disabled:pointer-events-none transition-colors',
        className,
      )}
    >
      {children}
    </button>
  );
}

// ── Card / Field ─────────────────────────────────────────────────────────────

export function Card({
  title,
  subtitle,
  action,
  children,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-line bg-panel shadow-[0_1px_2px_rgba(34,27,19,0.05)]">
      {(title || action) && (
        <header className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
          <div>
            {title && <h2 className="font-serif text-lg font-semibold text-ink">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-sm text-ink-soft">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      <div className="px-6 py-5">{children}</div>
    </section>
  );
}

export function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium tracking-wide text-ink-soft uppercase">{label}</span>
      {children}
    </label>
  );
}

export const inputCls = cn(
  'w-full rounded-md border border-line bg-panel px-3 py-2 text-sm text-ink',
  'placeholder:text-ink-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20',
  'disabled:bg-paper disabled:text-ink-faint',
);

// ── Feedback ─────────────────────────────────────────────────────────────────

export function ErrorNote({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return <p className="mt-3 rounded-md border border-danger/30 bg-danger-wash px-3 py-2 text-sm text-danger">{message}</p>;
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-ink-soft">
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-line border-t-accent" />
      {label}
    </div>
  );
}

// ── Confirm dialog ───────────────────────────────────────────────────────────

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  requireTyped,
  busy,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  /** When set, the user must type this exact string to enable Confirm. */
  requireTyped?: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState('');
  if (!open) return null;
  const mismatch = requireTyped !== undefined && typed !== requireTyped;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4" onClick={onCancel}>
      <div
        className="w-full max-w-md rounded-lg border border-line bg-panel p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="font-serif text-lg font-semibold text-ink">{title}</h3>
        <div className="mt-2 text-sm text-ink-soft">{body}</div>
        {requireTyped !== undefined && (
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={requireTyped}
            className={cn(inputCls, 'mt-4 font-mono text-xs')}
            autoFocus
          />
        )}
        <div className="mt-5 flex justify-end gap-2">
          <GhostButton onClick={onCancel} disabled={busy}>Cancel</GhostButton>
          <DangerButton onClick={onConfirm} disabled={busy || mismatch}>
            {busy ? 'Working…' : confirmLabel}
          </DangerButton>
        </div>
      </div>
    </div>
  );
}
