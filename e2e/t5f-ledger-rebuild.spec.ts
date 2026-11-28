import type { Locator, Page } from '@playwright/test'
import { expect, test } from './support/test'

// The Shelf's ledger switches between flat and grouped while the focus is in
// it (chrispezza/barback#174).
//
// - ADR-003 Consequences: "SPA routing/focus management must be handled
//   deliberately for accessibility (the design system's focus-visible and
//   keyboard rules)". frontend-spec §7: "all interactive elements
//   keyboard-operable, focus-visible 2px brass outline".
// - The ledger reads flat until the root names are read (one
//   GET /ingredients?filter[id]=… lookup), then grouped; and flat again when a
//   later lookup fails (#116). Each switch builds every row again under new
//   parents. The focus stays on the same bottle's Remove across either switch,
//   never on the page body. A group heading that held the focus (#172 sends it
//   there when a group empties) is gone once the ledger is flat: the focus goes
//   to the first bottle that heading named.
// - The Back Bar Design System readme, Visual foundations: "focus-visible only:
//   2px solid brass, 2px offset ... never removed".

const BRASS = 'rgb(198, 161, 91)'
const RING = { style: 'solid', width: '2px', color: BRASS, offset: '2px' }

const groupHeadings = (page: Page): Locator => page.getByRole('main').getByRole('heading', { level: 2 })

function removeControl(page: Page, name: string): Locator {
  return page.getByRole('main').getByRole('button', { name: `Remove ${name} from the shelf`, exact: true })
}

/** Whether a request URL is the root-name lookup, GET /ingredients?filter[id]=…. */
function isNameLookup(url: URL): boolean {
  return url.pathname === '/bar/api/ingredients' && url.searchParams.has('filter[id]')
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

test.describe('the ledger’s switch between flat and grouped keeps the focus (ADR-003; §7)', () => {
  test('a Remove focused while the ledger is flat keeps the focus once the groups are named', async ({
    page,
  }) => {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(isNameLookup, async (route) => {
      await held
      await route.fallback()
    })
    await page.goto('/shelf')
    await expect(page.locator('.shelf-count')).toHaveText('11 bottles on the shelf.')
    await expect(groupHeadings(page)).toHaveCount(0)

    // Reach it the way a keyboard does: from the Remove before it, by Tab.
    await removeControl(page, 'Club soda').focus()
    await page.keyboard.press('Tab')
    const gin = removeControl(page, 'Gin')
    await expect(gin).toBeFocused()

    release()
    await expect(groupHeadings(page)).toHaveCount(6)

    expect(await focusIsOn(page), 'the focus once the ledger is grouped').toBe('BUTTON Remove Gin from the shelf')
    await expect(gin).toBeFocused()
    expect(await focusRing(gin), 'the keyboard’s ring, still on Gin’s Remove').toEqual(RING)
  })

  test('a group heading that held the focus hands it to its first bottle when the ledger goes flat', async ({
    page,
  }) => {
    const profile = page.waitForResponse((r) => new URL(r.url()).pathname === '/bar/api/profile' && r.ok())
    await page.goto('/shelf')
    await expect(groupHeadings(page)).toHaveCount(6)
    await profile

    // From now on every name lookup fails: the next one is for the roots left
    // once Bitters has emptied.
    await page.route(isNameLookup, (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"Server Error"}' }),
    )
    await removeControl(page, 'Tonic').focus()
    await page.keyboard.press('Tab')
    await expect(removeControl(page, 'Angostura aromatic bitters')).toBeFocused()
    await page.keyboard.press('Enter')
    // #172: the Bitters group is gone, and the focus is on the heading in its place.
    await expect.poll(() => focusIsOn(page)).toBe('H2 Fortified wine · 1')

    // The lookup fails, retried, and the ledger reads flat.
    await expect(groupHeadings(page)).toHaveCount(0, { timeout: 10_000 })

    expect(await focusIsOn(page), 'the focus once the ledger is flat').toBe(
      'BUTTON Remove Sweet vermouth from the shelf',
    )
    await expect(removeControl(page, 'Sweet vermouth')).toBeFocused()
  })

  test('a Remove focused while the ledger is grouped keeps the focus when it goes flat', async ({ page }) => {
    const profile = page.waitForResponse((r) => new URL(r.url()).pathname === '/bar/api/profile' && r.ok())
    await page.goto('/shelf')
    await expect(groupHeadings(page)).toHaveCount(6)
    await profile

    await page.route(isNameLookup, (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"Server Error"}' }),
    )
    await removeControl(page, 'Tonic').focus()
    await page.keyboard.press('Tab')
    await expect(removeControl(page, 'Angostura aromatic bitters')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(() => focusIsOn(page)).toBe('H2 Fortified wine · 1')
    // The reader moves on into the group, to its one bottle's Remove.
    await page.keyboard.press('Tab')
    const vermouth = removeControl(page, 'Sweet vermouth')
    await expect(vermouth).toBeFocused()

    await expect(groupHeadings(page)).toHaveCount(0, { timeout: 10_000 })

    expect(await focusIsOn(page), 'the focus once the ledger is flat').toBe(
      'BUTTON Remove Sweet vermouth from the shelf',
    )
    await expect(vermouth).toBeFocused()
  })
})
