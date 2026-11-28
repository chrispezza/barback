import type { RefObject } from 'preact';
import { useLayoutEffect } from 'preact/hooks';

/**
 * Focus the first target that takes it, and say whether one did. An element
 * the keyboard cannot reach by itself (a heading, the screen) is lent
 * tabindex="-1" for as long as it holds focus, so it never joins the tab order
 * and the markup is as it was once focus moves on. A control keeps its own
 * place in the tab order.
 *
 * Every place the app hands focus on when the element that held it goes away
 * uses this, so a keyboard user never lands on <body> (ADR-003 Consequences:
 * focus is handled deliberately).
 */
export function moveFocus(targets: readonly HTMLElement[]): boolean {
  for (const target of targets) {
    const lent = !target.hasAttribute('tabindex') && target.tabIndex < 0;
    if (lent) target.setAttribute('tabindex', '-1');
    // The screen is a long way to scroll for; a heading is shown where it is.
    target.focus({ preventScroll: target.matches('main, body') });
    if (target.ownerDocument.activeElement === target) {
      if (lent) target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true });
      return true;
    }
    if (lent) target.removeAttribute('tabindex');
  }
  return false;
}

/** The screen on show and its heading, where focus goes when nothing nearer can take it. */
export function screenTargets(doc: Document): HTMLElement[] {
  const screen = doc.querySelector<HTMLElement>('main');
  if (screen === null) return [];
  const heading = screen.querySelector<HTMLElement>('h1');
  return heading === null ? [screen] : [heading, screen];
}

const HEADINGS = 'h1, h2, h3, h4, h5, h6';
/** A heading inside one of these heads that part of the screen, and only it. */
const PARTS = 'section, aside, article, nav';

/**
 * Where focus goes when the line that holds it goes: the nearest heading above
 * it that heads the part of the screen it is in (a heading inside a part the
 * line is not in heads that part), then the screen itself, which has no
 * heading above the line only while it shows the line alone.
 */
export function headingTargets(line: HTMLElement): HTMLElement[] {
  const screen = line.closest<HTMLElement>('main') ?? line.ownerDocument.body;
  const above = [...screen.querySelectorAll<HTMLElement>(HEADINGS)].filter((heading) => {
    const part = heading.closest(PARTS);
    const heads = part === null || !screen.contains(part) || part.contains(line);
    return heads && (heading.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  });
  return [...above.reverse(), screen];
}

/**
 * When the element `ref` holds unmounts with the focus in it, hand the focus
 * on once the commit that took it away is done. `plan` runs as the element
 * unmounts, while it and its neighbours are still in the document, and returns
 * what to try, in order, once the commit has run: a target the same commit
 * took away cannot take the focus and is passed over. Only focus that fell to
 * <body> is moved: a reader who has moved on keeps their place.
 */
export function useFocusOnLeave(
  ref: RefObject<HTMLElement>,
  plan: (el: HTMLElement) => () => readonly HTMLElement[],
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      const doc = el?.ownerDocument;
      if (!el || !doc || !el.contains(doc.activeElement)) return;
      const targets = plan(el);
      // After the commit, before the browser paints.
      queueMicrotask(() => {
        if (doc.activeElement === null || doc.activeElement === doc.body) moveFocus(targets());
      });
    };
  }, []);
}
