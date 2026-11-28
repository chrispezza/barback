import type { Locator, Page } from '@playwright/test'
import { I, defaultWorld, type WorldSeed } from '../test/fixtures/world'
import { expect, test } from './support/test'

// A To buy row on Tonight leaves the rail while the keyboard is on it
// (chrispezza/barback#184: its Remove; chrispezza/barback#191: its check-off).
//
// - ADR-003 Consequences: "SPA routing/focus management must be handled
//   deliberately for accessibility (the design system's focus-visible and
//   keyboard rules)". frontend-spec §7: "all interactive elements
//   keyboard-operable, focus-visible 2px brass outline".
// - Remove takes the row off at once (an optimistic write); a check-off takes
//   it off once the list is read back. Either way the focused control goes
//   with the row. The focus goes to the same control on the next row, or the
//   one before it when the row was the last, or, when the list empties, to the
//   "To buy" heading (focusable for the purpose, never a Tab stop). Never to
//   the page body, and never to the toast (#175).
// - The Back Bar Design System readme, Visual foundations: "focus-visible only:
//   2px solid brass, 2px offset ... never removed".

const BRASS = 'rgb(198, 161, 91)'
const RING = { style: 'solid', width: '2px', color: BRASS, offset: '2px' }

/**
 * The default bar with the Whiskey Sour's optional egg white on the shelf, as
 * e2e/tonight.spec.ts builds it, with Campari and Scotch whisky listed. Scotch
 * whisky unlocks more, so it is ranked first.
 */
function tonightWorld(): WorldSeed {
  const w = defaultWorld()
  w.shelf.push(I.eggWhite)
  w.list = [I.campari, I.scotch]
  return w
}

const rail = (page: Page) => page.locator('#buy')
/** A To buy row's check-off control; its name starts with the bottle. */
const checkOff = (page: Page, name: string) =>
  rail(page).locator('.shopping-row-line').getByRole('button', { name: new RegExp(`^${name}`) })
const removeControl = (page: Page, name: string) =>
  rail(page).getByRole('button', { name: `Remove ${name} from the list`, exact: true })
const toBuyHeading = (page: Page) => rail(page).getByRole('heading', { level: 2, name: /^To buy/ })

/** What holds the focus, as a screen reader would name it, or the page body. */
function focusIsOn(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement
    if (el === null || el === document.body) return 'the page body'
    const name = el.getAttribute('aria-label') ?? el.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    return `${el.tagName} ${name}`
  })
}

async function focusRing(target: Locator) {
  return target.evaluate((el) => {
    const s = getComputedStyle(el)
    return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, offset: s.outlineOffset }
  })
}

/** Open Tonight and wait until To buy is read and ranked: Scotch whisky, then Campari. */
async function openTonight(page: Page): Promise<void> {
  await page.goto('/tonight')
  await expect(toBuyHeading(page)).toHaveText('To buy · 2')
  await expect
    .poll(() =>
      rail(page)
        .getByRole('button', { name: /^Remove .* from the list$/ })
        .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))),
    )
    .toEqual(['Remove Scotch whisky from the list', 'Remove Campari from the list'])
}

test.use({ world: tonightWorld() })

test.describe('Remove on a To buy row leaves the focus in the rail (#184)', () => {
  test('hands the focus to the next row’s Remove, then to the To buy heading', async ({ page }) => {
    await openTonight(page)
    // Reach it the way a keyboard does: from the row's check-off, by Tab.
    await checkOff(page, 'Scotch whisky').focus()
    await page.keyboard.press('Tab')
    await expect(removeControl(page, 'Scotch whisky')).toBeFocused()

    await page.keyboard.press('Enter')

    await expect(removeControl(page, 'Scotch whisky')).toHaveCount(0)
    expect(await focusIsOn(page), 'the focus once Scotch whisky’s row is gone').toBe(
      'BUTTON Remove Campari from the list',
    )
    const next = removeControl(page, 'Campari')
    await expect(next).toBeFocused()
    expect(await focusRing(next), 'the keyboard’s ring on the next Remove').toEqual(RING)

    await page.keyboard.press('Enter')

    await expect(removeControl(page, 'Campari')).toHaveCount(0)
    await expect(toBuyHeading(page)).toHaveText('To buy · 0')
    expect(await focusIsOn(page), 'the focus once the list is empty').toBe('H2 To buy · 0')
    const heading = toBuyHeading(page)
    await expect(heading).toBeFocused()
    // Focusable for the purpose, never a Tab stop of its own.
    await expect(heading).toHaveAttribute('tabindex', '-1')
    expect(await focusRing(heading), 'the keyboard’s ring on the heading').toEqual(RING)
  })
})

test.describe('a check-off by keyboard leaves the focus in the rail (#191)', () => {
  test('hands the focus to the row before’s check-off, then to the To buy heading', async ({ page }) => {
    await openTonight(page)
    await removeControl(page, 'Scotch whisky').focus()
    await page.keyboard.press('Tab')
    const campari = checkOff(page, 'Campari')
    await expect(campari).toBeFocused()

    await page.keyboard.press('Enter')

    // The row leaves once the check-off's list read-back lands.
    await expect(campari).toHaveCount(0, { timeout: 10_000 })
    const scotch = checkOff(page, 'Scotch whisky')
    expect(await focusIsOn(page), 'the focus once Campari’s row is gone').toMatch(/^BUTTON Scotch whisky/)
    await expect(scotch).toBeFocused()
    expect(await focusRing(scotch), 'the keyboard’s ring on the check-off').toEqual(RING)

    await page.keyboard.press('Enter')

    await expect(scotch).toHaveCount(0, { timeout: 10_000 })
    await expect(toBuyHeading(page)).toHaveText('To buy · 0')
    expect(await focusIsOn(page), 'the focus once the list is empty').toBe('H2 To buy · 0')
    await expect(toBuyHeading(page)).toBeFocused()
  })
})
