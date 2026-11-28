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
