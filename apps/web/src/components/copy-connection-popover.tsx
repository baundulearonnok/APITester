import { ClipboardCheck, ClipboardCopy, KeyRound, Loader2 } from 'lucide-react';
import * as React from 'react';
import { Button } from '@/components/ui';
import {
  CONNECTION_EXPORT_FORMATS,
  formatConnectionConfig,
  type ConnectionExportFormat,
  type ConnectionExportInput,
  writeToClipboard,
} from '@/lib/connection-export';
import { cn } from '@/lib/utils';

export interface CopyConnectionPopoverProps {
  /** Base URL, model key, preset, and headers to render into the output. */
  input: ConnectionExportInput;
  /**
   * Resolves the plaintext API key. Only invoked after the user explicitly
   * opts in — never on mount, so secrets stay in the vault until requested.
   */
  resolveApiKey?: () => Promise<string>;
  /** Where the trigger button sits relative to the panel. */
  align?: 'left' | 'right';
  disabled?: boolean;
  buttonLabel?: string;
  className?: string;
  onNotify?: (payload: { type: 'success' | 'warning' | 'info' | 'error'; title: string; message?: string }) => void;
}

export function CopyConnectionPopover({
  input,
  resolveApiKey,
  align = 'right',
  disabled = false,
  buttonLabel = 'Copy config',
  className,
  onNotify,
}: CopyConnectionPopoverProps) {
  const [open, setOpen] = React.useState(false);
  const [format, setFormat] = React.useState<ConnectionExportFormat>('text');
  const [includeKey, setIncludeKey] = React.useState(false);
  const [apiKey, setApiKey] = React.useState<string | null>(null);
  const [loadingKey, setLoadingKey] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);

  const canIncludeKey = Boolean(resolveApiKey);
  // Close on outside click / Escape so the panel never traps the user.
  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleToggleKey = async (next: boolean) => {
    setIncludeKey(next);
    if (!next || apiKey || !resolveApiKey) return;
    setLoadingKey(true);
    try {
      const secret = await resolveApiKey();
      setApiKey(secret);
    } catch (err) {
      setIncludeKey(false);
      onNotify?.({
        type: 'error',
        title: 'Could not read API key',
        message: (err as Error).message,
      });
    } finally {
      setLoadingKey(false);
    }
  };

  // The preview NEVER renders the real secret — it shows a placeholder so the
  // key can be copied to the clipboard but never displayed on screen.
  const preview = formatConnectionConfig(
    { ...input, apiKey: includeKey ? '••••••••' : null },
    format,
  );

  const handleCopy = async () => {
    const text = formatConnectionConfig(
      { ...input, apiKey: includeKey ? apiKey : null },
      format,
    );
    const ok = await writeToClipboard(text);
    if (!ok) {
      onNotify?.({
        type: 'error',
        title: 'Clipboard blocked',
        message: 'Select the text below and copy it manually.',
      });
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    onNotify?.({
      type: 'success',
      title: 'Connection config copied',
      message: includeKey
        ? 'Includes your API key — clear your clipboard when done.'
        : 'Base URL and model name only.',
    });
  };

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className="h-7 px-2.5"
      >
        {copied ? <ClipboardCheck className="h-3 w-3 text-success" /> : <ClipboardCopy className="h-3 w-3" />}
        {buttonLabel}
      </Button>

      {open ? (
        <div
          role="dialog"
          aria-label="Copy connection config"
          className={cn(
            'absolute bottom-full z-40 mb-1.5 w-80 space-y-2.5 rounded-xl border border-border-strong bg-surface p-3 text-xs shadow-xl',
            align === 'right' ? 'right-0' : 'left-0',
          )}
        >
          <div className="space-y-1">
            <label htmlFor="copy-connection-format" className="text-[10px] uppercase text-fg-muted">
              Format
            </label>
            <div role="radiogroup" aria-label="Output format" className="flex flex-wrap gap-1">
              {CONNECTION_EXPORT_FORMATS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={format === option.value}
                  onClick={() => setFormat(option.value)}
                  className={cn(
                    'rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                    format === option.value
                      ? 'border-accent/40 bg-accent-soft text-accent'
                      : 'border-border bg-elevated text-fg-secondary hover:text-fg',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <label
            className={cn(
              'flex items-start gap-2 rounded-lg border border-border bg-elevated/60 p-2',
              canIncludeKey ? 'cursor-pointer' : 'cursor-not-allowed opacity-60',
            )}
          >
            <input
              type="checkbox"
              checked={includeKey}
              disabled={!canIncludeKey || loadingKey}
              onChange={(e) => void handleToggleKey(e.target.checked)}
              className="mt-0.5 rounded border-border-strong accent-accent"
            />
            <span className="space-y-0.5">
              <span className="flex items-center gap-1 font-medium text-fg">
                <KeyRound className="h-3 w-3" />
                Include API key
                {loadingKey ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              </span>
              <span className="block text-[10px] leading-snug text-fg-muted">
                Off by default. A live secret on the clipboard can be captured by clipboard
                managers.
              </span>
            </span>
          </label>

          <pre
            data-testid="copy-connection-preview"
            className="max-h-40 overflow-auto rounded-lg border border-border bg-code-bg p-2 font-mono text-[11px] leading-relaxed text-fg-secondary whitespace-pre-wrap break-all"
          >
            {preview}
          </pre>

          <div className="flex justify-end gap-1.5">
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)} className="h-7 px-2.5">
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void handleCopy()}
              disabled={loadingKey}
              className="h-7 px-2.5"
            >
              {copied ? <ClipboardCheck className="h-3 w-3" /> : <ClipboardCopy className="h-3 w-3" />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
