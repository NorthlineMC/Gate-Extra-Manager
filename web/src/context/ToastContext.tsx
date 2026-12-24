import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from '../lib/cn';

export type ToastType = 'success' | 'info' | 'warn' | 'error';

export interface ToastItem {
  id: string;
  type: ToastType;
  title: string;
  message?: string;
}

interface ToastContextValue {
  toast: (item: Omit<ToastItem, 'id'> & { durationMs?: number }) => void;
  success: (title: string, message?: string) => void;
  info: (title: string, message?: string) => void;
  warn: (title: string, message?: string) => void;
  error: (title: string, message?: string) => void;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef<Map<string, number>>(new Map());

  const dismiss = useCallback((id: string) => {
    const t = timers.current.get(id);
    if (t) {
      window.clearTimeout(t);
      timers.current.delete(id);
    }
    setItems((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const toast = useCallback(
    ({
      type,
      title,
      message,
      durationMs,
    }: Omit<ToastItem, 'id'> & { durationMs?: number }) => {
      const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setItems((prev) => [...prev.slice(-4), { id, type, title, message }]);

      // Errors stay sticky until manually dismissed unless explicit durationMs is passed
      const ms = durationMs ?? (type === 'error' ? 0 : 4200);
      if (ms > 0) {
        const timerId = window.setTimeout(() => dismiss(id), ms);
        timers.current.set(id, timerId);
      }
    },
    [dismiss],
  );

  const value = useMemo<ToastContextValue>(
    () => ({
      toast,
      success: (title, message) => toast({ type: 'success', title, message }),
      info: (title, message) => toast({ type: 'info', title, message }),
      warn: (title, message) => toast({ type: 'warn', title, message }),
      error: (title, message) => toast({ type: 'error', title, message }),
      dismiss,
    }),
    [toast, dismiss],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed right-4 top-14 z-50 flex w-full max-w-[360px] flex-col gap-2"
      >
        {items.map((item) => {
          const Icon =
            item.type === 'success'
              ? CheckCircle2
              : item.type === 'warn'
                ? AlertTriangle
                : item.type === 'error'
                  ? AlertCircle
                  : Info;

          const accent =
            item.type === 'success'
              ? 'border-l-[var(--status-ok)]'
              : item.type === 'warn'
                ? 'border-l-[var(--status-warn)]'
                : item.type === 'error'
                  ? 'border-l-[var(--status-danger)]'
                  : 'border-l-[var(--accent)]';

          const iconColor =
            item.type === 'success'
              ? 'text-[var(--status-ok)]'
              : item.type === 'warn'
                ? 'text-[var(--status-warn)]'
                : item.type === 'error'
                  ? 'text-[var(--status-danger)]'
                  : 'text-[var(--accent-fg)]';

          return (
            <div
              key={item.id}
              className={cn(
                'pointer-events-auto flex items-start gap-2.5 rounded-[6px] border border-[var(--border-default)] border-l-[3px] bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-[var(--shadow-popover)]',
                accent,
              )}
            >
              <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', iconColor)} />
              <div className="min-w-0 flex-1">
                <p className="m-0 text-[13px] font-medium leading-5 text-[var(--text-primary)]">
                  {item.title}
                </p>
                {item.message && (
                  <p className="m-0 mt-0.5 break-words text-[12px] leading-4 text-[var(--text-secondary)]">
                    {item.message}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                aria-label="Close"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
