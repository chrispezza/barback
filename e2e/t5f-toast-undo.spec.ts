import type { Locator, Page } from '@playwright/test'
import { expect, test } from './support/test'

// A toast's Undo, pressed from the keyboard (chrispezza/barback#175).
//
// - ADR-003 Consequences: "SPA routing/focus management must be handled
//   deliberately for accessibility (the design system's focus-visible and
//   keyboard rules)". frontend-spec §7: "all interactive elements
//   keyboard-operable, focus-visible 2px brass outline".
// - Pressing Undo closes its toast, and the focused button with it. The focus
//   goes back to where it was before the reader moved to the toast, never to
//   the page body. The Shelf's Remove is the toast with an Undo that a keyboard
//   reaches most: after Remove the focus is on the next bottle's Remove (#172),
//   and it goes back there.
// - The Back Bar Design System readme, Visual foundations: "focus-visible only:
//   2px solid brass, 2px offset ... never removed".

const BRASS = 'rgb(198, 161, 91)'
const RING = { style: 'solid', width: '2px', color: BRASS, offset: '2px' }

function removeControl(page: Page, name: string): Locator {
  return page.getByRole('main').getByRole('button', { name: `Remove ${name} from the shelf`, exact: true })
}

/** The Shelf's destructive toast, which carries the Undo. */
function removedToast(page: Page): Locator {
  return page.getByRole('alert').filter({ hasText: 'Bottle removed from the shelf.' })
}

/** What holds the focus, as a screen reader would name it, or the page body. */
function focusIsOn(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement
    if (el === null || el === document.body) return 'the page body'
    const name = el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''
    return `${el.tagName} ${name}`
  })
}

async function focusRing(target: Locator) {
  return target.evaluate((el) => {
    const s = getComputedStyle(el)
    return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, offset: s.outlineOffset }
  })
}

async function openShelf(page: Page): Promise<void> {
  const profile = page.waitForResponse((r) => new URL(r.url()).pathname === '/bar/api/profile' && r.ok())
  await page.goto('/shelf')
  await expect(page.locator('.shelf-count')).toHaveText('11 bottles on the shelf.')
  await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveCount(6)
  await profile
}

test.describe('a toast’s Undo leaves the focus on the page (ADR-003; §7)', () => {
  test('Enter on the Shelf’s Undo hands the focus back to where it was before the toast', async ({ page }) => {
    await openShelf(page)
    await removeControl(page, 'Bourbon whiskey').focus()
    await page.keyboard.press('Tab')
    await expect(removeControl(page, 'Gin')).toBeFocused()
    await page.keyboard.press('Enter')
    const before = removeControl(page, 'Laphroaig 10')
    await expect(before).toBeFocused()

    const undo = removedToast(page).getByRole('button', { name: 'Undo' })
    await undo.focus()
    await expect(undo).toBeFocused()
    await page.keyboard.press('Enter')

    await expect(removedToast(page)).toHaveCount(0)
    await expect(removeControl(page, 'Gin')).toBeVisible()
    expect(await focusIsOn(page), 'the focus once the toast is gone').toBe(
      'BUTTON Remove Laphroaig 10 from the shelf',
    )
    await expect(before).toBeFocused()
    expect(await focusRing(before), 'the keyboard’s ring where the focus went back to').toEqual(RING)
  })
})
