import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import * as React from 'react';
import { cn } from '@/lib/utils';
import { type ToastItem, type ToastVariant, useWorkbenchStore } from '@/stores/workbench-store';

const TOAST_STYLES: Record<
  ToastVariant,
  { border: string; icon: React.ComponentType<{ className?: string }>; iconColor: string }
> = {
  success: {
    border: 'border-success/40 bg-surface',
    icon: CheckCircle2,
    iconColor: 'text-success',
  },
  warning: {
    border: 'border-warning/40 bg-surface',
    icon: AlertTriangle,
    iconColor: 'text-warning',
  },
  error: {
    border: 'border-danger/40 bg-surface',
    icon: XCircle,
    iconColor: 'text-danger',
  },
  info: {
    border: 'border-accent/40 bg-surface',
    icon: Info,
    iconColor: 'text-accent',
  },
};

function ToastEntry({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}) {
  React.useEffect(() => {
    const duration = toast.durationMs ?? 4500;
    if (duration <= 0) return;
    const timer = window.setTimeout(() => onDismiss(toast.id), duration);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.durationMs, onDismiss]);

  const meta = TOAST_STYLES[toast.type];
  const Icon = meta.icon;

  return (
    <div
      role={toast.type === 'error' ? 'alert' : 'status'}
      className={cn(
        'pointer-events-auto flex w-[min(21rem,calc(100vw-2rem))] items-start gap-2.5 rounded-lg border px-3.5 py-2.5 shadow-lg',
        meta.border,
      )}
    >
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', meta.iconColor)} />
      <div className="min-w-0 flex-1">
        <div className="text-xs font-semibold text-fg">{toast.title}</div>
        {toast.message ? (
          <div className="mt-0.5 text-xs text-fg-secondary break-words">{toast.message}</div>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label={`Dismiss notification ${toast.title}`}
        className="rounded p-0.5 text-fg-muted hover:bg-elevated hover:text-fg cursor-pointer"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function ToastContainer() {
  const toasts = useWorkbenchStore((s) => s.toasts);
  const dismissToast = useWorkbenchStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-label="Notifications"
      className="pointer-events-none fixed top-16 right-4 z-50 flex flex-col gap-2"
    >
      {toasts.map((toast) => (
        <ToastEntry key={toast.id} toast={toast} onDismiss={dismissToast} />
      ))}
    </div>
  );
}
