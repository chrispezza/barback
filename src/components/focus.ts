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
