import { useLayoutEffect, useRef } from 'preact/hooks';
import { Button } from '@ds/core/Button';
import { headingTargets, moveFocus } from './focus';

/**
 * Inline failure voice — quiet, honest, never a modal (frontend-spec §5).
 *
 * - `announce` (default true): the line is an alert (WCAG 4.1.3). A screen
 *   whose one failure stops several sections announces it once: the other
 *   lines say the same words with `announce={false}` (chrispezza/barback#71).
 * - `retries`: what the Retry asks again ("the drinks you can pour"). It names
 *   the button "Retry …", so several on one screen are told apart; the visible
 *   label stays the one word (the design system's "Iconography": affordances
 *   are words; WCAG 2.5.3, the name starts with it). Without it the button is
 *   named "Retry".
 *
 * A Retry that answers takes the line away, and with it the focused button.
 * Focus then goes to the heading of the part of the screen the line was in,
 * never to <body> (ADR-003 Consequences: focus is handled deliberately).
 */
export function ErrorLine({
  onRetry,
  announce = true,
  retries,
}: {
  onRetry?: () => void;
  announce?: boolean;
  retries?: string;
}) {
  const line = useRef<HTMLParagraphElement>(null);
  // A layout effect, so its cleanup is in place from the first commit: it runs
  // as the line unmounts, while the line and the headings around it are still
  // in the document and the focused button has not yet gone.
  useLayoutEffect(() => {
    const el = line.current;
    return () => {
      if (el !== null && el.contains(el.ownerDocument.activeElement)) moveFocus(headingTargets(el));
    };
  }, []);
  return (
    <p ref={line} class="recipe-aside" role={announce ? 'alert' : undefined}>
      The bar didn’t answer — try again.{' '}
      {onRetry && (
        <Button
          variant="ghost"
          size="sm"
          aria-label={retries === undefined ? undefined : `Retry ${retries}`}
          onClick={onRetry}
        >
          Retry
        </Button>
      )}
    </p>
  );
}
