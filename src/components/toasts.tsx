import { useEffect, useRef, useState } from 'preact/hooks';
import { Toast } from '@ds/feedback/Toast';
import { moveFocus, screenTargets } from './focus';
import { ACTION_MS, RECEIPT_MS } from './toast-timing';

export interface ToastMessage {
  message: string;
  tone?: 'neutral' | 'destructive';
  actionLabel?: string;
  onAction?: () => void;
}

let push: ((t: ToastMessage) => void) | null = null;

/** Fire-and-forget from anywhere (mutation callbacks included). */
export function showToast(t: ToastMessage): void {
  push?.(t);
}

// A toast that carries an action (Undo) is a decision, not a receipt — it gets
// twice the time (toast-timing.ts) and pauses while pointed at or focused.
// Toasts queue rather than replace, so an Undo is never wiped by the next
// message.
//
// Pressing the action closes the toast, and the focused button with it. The
// focus goes back first to where it was before the reader moved to the toast,
// or, when that has gone, to the screen's heading: never to <body> (ADR-003
// Consequences; chrispezza/barback#175).

export function ToastHost() {
  const [queue, setQueue] = useState<ToastMessage[]>([]);
  const [isPaused, setIsPaused] = useState(false);
  const current = queue[0];
  const host = useRef<HTMLDivElement>(null);
  /** What held the focus before it came into the toast from outside. */
  const cameFrom = useRef<HTMLElement | null>(null);

  useEffect(() => {
    push = (t) => setQueue((q) => [...q, t]);
    return () => {
      push = null;
    };
  }, []);

  useEffect(() => {
    if (!current || isPaused) return;
    const t = setTimeout(
      () => setQueue((q) => q.slice(1)),
      current.actionLabel ? ACTION_MS : RECEIPT_MS,
    );
    return () => clearTimeout(t);
  }, [current, isPaused]);

  if (!current) return null;
  return (
    <div
      ref={host}
      class="toast-host"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocusIn={(e) => {
        setIsPaused(true);
        const from = e.relatedTarget;
        if (!(from instanceof Node && e.currentTarget.contains(from))) {
          cameFrom.current = from instanceof HTMLElement ? from : null;
        }
      }}
      onFocusOut={() => setIsPaused(false)}
    >
      <Toast
        message={current.message}
        tone={current.tone}
        actionLabel={current.actionLabel}
        onAction={() => {
          const el = host.current;
          if (el !== null && el.contains(el.ownerDocument.activeElement)) {
            const back = cameFrom.current;
            moveFocus([...(back?.isConnected ? [back] : []), ...screenTargets(el.ownerDocument)]);
          }
          cameFrom.current = null;
          current.onAction?.();
          setQueue((q) => q.slice(1));
        }}
      />
    </div>
  );
}
