import type { Locator, Page } from '@playwright/test'
import { expect, test } from './support/test'

// "Show all families" on Tonight's family empty state, pressed from the
// keyboard (chrispezza/barback#185).
//
// - ADR-003 Consequences: "SPA routing/focus management must be handled
//   deliberately for accessibility (the design system's focus-visible and
//   keyboard rules)". frontend-spec §7: "all interactive elements
//   keyboard-operable, focus-visible 2px brass outline".
// - The button changes only the query (/tonight?family=tiki → /tonight), so the
//   route change's own focus move (RouteEffects, path changes only) does
//   nothing, and the empty state goes with the focused button. The focus goes
//   to the family bar's ALL segment: the control that now holds the choice the
//   reader made. Never to the page body.
// - The Back Bar Design System readme, Visual foundations: "focus-visible only:
//   2px solid brass, 2px offset (inset −2px inside segmented controls)".
//
// In the default world the tiki family holds no drinks, so its empty state
// leads with Show all families and offers no Browse.

const BRASS = 'rgb(198, 161, 91)'
const SEGMENT_RING = { style: 'solid', width: '2px', color: BRASS, offset: '-2px' }

const familyBar = (page: Page) => page.getByRole('group', { name: 'Drink family' })
const segment = (page: Page, name: string) => familyBar(page).getByRole('button', { name, exact: true })
const pourHeading = (page: Page) => page.locator('#pour').getByRole('heading', { level: 2 })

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

test('Show all families hands the focus to the family bar’s ALL segment (#185)', async ({ page }) => {
  await page.goto('/tonight?family=tiki')
  await expect(pourHeading(page)).toHaveText('tiki drinks you can pour · 0')
  const showAll = page.locator('#pour').getByRole('button', { name: 'Show all families', exact: true })
  await expect(showAll).toBeVisible()
  await showAll.focus()
  await expect(showAll).toBeFocused()

  await page.keyboard.press('Enter')

  await expect(page).toHaveURL(/\/tonight$/)
  await expect(pourHeading(page)).toHaveText('You can pour · 5')
  const all = segment(page, 'ALL')
  await expect(all).toHaveAttribute('aria-pressed', 'true')
  expect(await focusIsOn(page), 'the focus once Tonight pours again').toBe('BUTTON ALL')
  await expect(all).toBeFocused()
  expect(await focusRing(all), 'the keyboard’s ring on the ALL segment').toEqual(SEGMENT_RING)
  // Still the bar's one Tab stop.
  await expect(all).toHaveAttribute('tabindex', '0')
})
