import type { Locator, Page } from '@playwright/test'
import { I, bareWorld, defaultWorld, type CocktailSeed, type WorldSeed } from '../test/fixtures/world'
import { expect, test } from './support/test'

// A control held while its write is out, or at the end of what it pages
// through, keeps the focus a keyboard gave it (chrispezza/barback#159).
//
// - ADR-003 Consequences: "SPA routing/focus management must be handled
//   deliberately for accessibility (the design system's focus-visible and
//   keyboard rules)". frontend-spec §7: "all interactive elements
//   keyboard-operable, focus-visible 2px brass outline".
// - Chromium blurs a focused button that gains the `disabled` attribute, and
//   the focus does not come back when it is removed: it is left on the page
//   body. A hold is aria-disabled instead (as the classics' Choose and the
//   recipe's list actions are): the control keeps the focus, and turns away a
//   press itself. Where the answer replaces the control, the focus goes to
//   what replaced it, or to the next control of its kind.
// - The Index pager's ends are not holds: Previous on the first page and Next
//   on the last stay disabled. A press that reaches an end hands the focus to
//   the pager's other button before its own is disabled.

const BRASS = 'rgb(198, 161, 91)'
const RING = { style: 'solid', width: '2px', color: BRASS, offset: '2px' }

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

test.describe('Login (#159)', () => {
  test.use({ signedIn: false, world: bareWorld() })

  test('Log in keeps the focus while the login is out, and after a refusal', async ({ page, bar }) => {
    await page.goto('/login')
    await page.getByLabel('Email').fill('admin@example.com')
    await page.getByLabel('Password').fill('not-the-password')
    const logIn = page.getByRole('button', { name: 'Log in' })
    await logIn.focus()
    bar.slowDown(800)

    await page.keyboard.press('Enter')

    await expect(logIn).toHaveAttribute('aria-disabled', 'true')
    expect(await focusIsOn(page), 'the focus while the login is out').toBe('BUTTON Log in')
    await expect(page.getByRole('alert')).toHaveText('That login did not take — check the email and password.')
    await expect(logIn).not.toHaveAttribute('aria-disabled')
    expect(await focusIsOn(page), 'the focus once the login is refused').toBe('BUTTON Log in')
    expect(await focusRing(logIn), 'the keyboard’s ring on Log in').toEqual(RING)
  })
})

/** The default bar with the egg white on the shelf, as e2e/tonight.spec.ts builds it. */
function tonightWorld(change?: (w: WorldSeed) => void): WorldSeed {
  const w = defaultWorld()
  w.shelf.push(I.eggWhite)
  change?.(w)
  return w
}

const rail = (page: Page) => page.locator('#buy')
const toBuy = (page: Page) => rail(page).getByRole('heading', { level: 2, name: /^To buy/ })

test.describe('Tonight’s "Add to the list" chips (#159)', () => {
  test.use({ world: tonightWorld() })

  test('a chip keeps the focus while its write is out, and after', async ({ page, bar }) => {
    await page.goto('/tonight')
    await expect(toBuy(page)).toHaveText('To buy · 0')
    await rail(page).getByRole('searchbox', { name: 'Add to the list' }).fill('lime')
    const chip = rail(page).locator('.chip-row').getByRole('button', { name: 'Lime juice', exact: true })
    await expect(chip).toHaveAttribute('aria-pressed', 'false')
    await chip.focus()
    bar.slowDown(800)

    await page.keyboard.press('Enter')

    await expect(chip).toHaveAttribute('aria-disabled', 'true')
    expect(await focusIsOn(page), 'the focus while the write is out').toBe('BUTTON Lime juice')
    await expect(chip).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 })
    await expect(toBuy(page)).toHaveText('To buy · 1')
    expect(await focusIsOn(page), 'the focus once the bottle is listed').toBe('BUTTON ✓Lime juice')
    await expect(chip).toBeFocused()
    expect(await focusRing(chip), 'the keyboard’s ring on the chip').toEqual(RING)
  })
})

test.describe('a near miss’s List it (#159)', () => {
  test.use({ world: tonightWorld() })

  test('hands the focus to the word Listed that replaces it', async ({ page }) => {
    await page.goto('/tonight')
    const negroni = page
      .locator('#near')
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: /^Negroni/ }) })
    const listIt = negroni.getByRole('button', { name: 'List it: Campari', exact: true })
    await listIt.focus()

    await page.keyboard.press('Enter')

    const listed = negroni.getByText('Listed', { exact: true })
    await expect(listed).toBeVisible()
    expect(await focusIsOn(page), 'the focus once Campari is listed').toBe('SPAN Listed')
    await expect(listed).toBeFocused()
    // Focusable for the purpose, never a Tab stop of its own.
    await expect(listed).toHaveAttribute('tabindex', '-1')
  })
})

/**
 * A well-stocked bar (as e2e/buy-restock.spec.ts builds it): Buy next is Rye
 * whiskey, and Restock next reads Tequila, Vodka, Cointreau, Campari.
 */
function stocked(): WorldSeed {
  const w = defaultWorld()
  w.shelf = [...w.shelf, I.scotch, I.darkRum, I.islayScotch]
  return w
}

const restockRow = (page: Page, name: string) =>
  rail(page).locator('.restock-row').filter({ has: page.locator('.restock-name', { hasText: name }) })

test.describe('the rail’s List it (#159)', () => {
  test.use({ world: stocked() })

  test('Buy next’s List it keeps the focus while its write is out, and as the next pick takes its place', async ({
    page,
    bar,
  }) => {
    await page.goto('/tonight')
    const buyNext = rail(page).locator('.buy-next')
    await expect(buyNext.locator('.buy-next-name')).toHaveText('Rye whiskey')
    await expect(restockRow(page, 'Campari')).toBeVisible()
    const listIt = buyNext.getByRole('button', { name: 'List it' })
    await listIt.focus()
    bar.slowDown(800)

    await page.keyboard.press('Enter')

    await expect(listIt).toHaveAttribute('aria-disabled', 'true')
    expect(await focusIsOn(page), 'the focus while the write is out').toBe('BUTTON List it')
    await expect(buyNext.locator('.buy-next-name')).toHaveText('Tequila', { timeout: 10_000 })
    expect(await focusIsOn(page), 'the focus once the next pick is up').toBe('BUTTON List it')
    await expect(listIt).toBeFocused()
  })

  test('a Restock next row’s List it hands the focus to the List it now in its place', async ({ page }) => {
    await page.goto('/tonight')
    await expect(rail(page).locator('.restock-name')).toHaveText(['Tequila', 'Vodka', 'Cointreau', 'Campari'])
    await restockRow(page, 'Vodka').getByRole('button', { name: 'List it' }).focus()

    await page.keyboard.press('Enter')

    // Vodka leaves for the list; the ranking's next bottle joins at the end.
    await expect(rail(page).locator('.restock-name')).toHaveText(
      ['Tequila', 'Cointreau', 'Campari', 'Coffee liqueur'],
      { timeout: 10_000 },
    )
    expect(await focusIsOn(page), 'the focus once Vodka’s row is gone').toBe('BUTTON List it')
    const cointreau = restockRow(page, 'Cointreau').getByRole('button', { name: 'List it' })
    await expect(cointreau).toBeFocused()
    expect(await focusRing(cointreau), 'the keyboard’s ring on the next List it').toEqual(RING)
  })
})

test.describe('a near miss’s List it whose write failed (#159)', () => {
  test.use({ world: stocked() })

  test('pulls no focus when its bottle is listed later from elsewhere', async ({ page, bar }) => {
    await page.goto('/tonight')
    await expect(rail(page).locator('.restock-name')).toHaveText(['Tequila', 'Vodka', 'Cointreau', 'Campari'])
    const negroni = page
      .locator('#near')
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: /^Negroni/ }) })
    const listReads = bar.calls('GET', /^\/users\/\d+\/shopping-list$/).length
    bar.fail(/\/shopping-list\/batch-store$/, { method: 'POST', times: 1 })
    await negroni.getByRole('button', { name: 'List it: Campari', exact: true }).focus()
    await page.keyboard.press('Enter')
    // The write is refused and said so; once the list is read back the hold
    // ends, the action stands, and it holds the focus.
    await expect(page.locator('.toast-host')).toContainText('The list didn’t take that change.')
    await expect
      .poll(() => bar.calls('GET', /^\/users\/\d+\/shopping-list$/).length, { timeout: 10_000 })
      .toBeGreaterThan(listReads)
    await expect(negroni.getByRole('button', { name: 'List it: Campari', exact: true })).not.toHaveAttribute(
      'aria-disabled',
      { timeout: 10_000 },
    )
    await expect(negroni.getByRole('button', { name: 'List it: Campari', exact: true })).toBeFocused()

    // Campari is listed from its Restock next row instead.
    await restockRow(page, 'Campari').getByRole('button', { name: 'List it' }).focus()
    await page.keyboard.press('Enter')

    await expect(restockRow(page, 'Campari')).toHaveCount(0, { timeout: 10_000 })
    await expect(negroni.getByText('Listed', { exact: true })).toBeVisible()
    expect(await focusIsOn(page), 'the focus once Campari’s row is gone').toBe('BUTTON List it')
    await expect(rail(page).locator('.restock-row').getByRole('button', { name: 'List it' }).last()).toBeFocused()
  })
})

/** Forty more drinks, so the Index (50 a page) reads two pages. */
function twoPages(): WorldSeed {
  const w = defaultWorld()
  const more: CocktailSeed[] = Array.from({ length: 40 }, (_, n) => ({
    id: 9000 + n,
    name: `Zz house pour ${String(n + 1).padStart(2, '0')}`,
    lines: [{ ingredientId: I.gin, amount: 60, units: 'ml' }],
    instructions: 'Stir with ice and strain.',
  }))
  w.cocktails = [...w.cocktails, ...more]
  return w
}

test.describe('the Index pager (#159)', () => {
  test.use({ world: twoPages() })

  test('a press that reaches an end hands the focus to the other way', async ({ page }) => {
    await page.goto('/drinks')
    const pager = page.locator('.pager')
    await expect(pager.locator('.pager-info')).toHaveText('Page 1 of 2')
    const previous = pager.getByRole('button', { name: 'Previous' })
    const next = pager.getByRole('button', { name: 'Next' })
    await next.focus()

    await page.keyboard.press('Enter')

    await expect(pager.locator('.pager-info')).toHaveText('Page 2 of 2')
    await expect(next).toBeDisabled()
    expect(await focusIsOn(page), 'the focus on the last page').toBe('BUTTON Previous')
    await expect(previous).toBeFocused()
    expect(await focusRing(previous), 'the keyboard’s ring on Previous').toEqual(RING)

    await page.keyboard.press('Enter')

    await expect(pager.locator('.pager-info')).toHaveText('Page 1 of 2')
    await expect(previous).toBeDisabled()
    expect(await focusIsOn(page), 'the focus on the first page').toBe('BUTTON Next')
    await expect(next).toBeFocused()
  })
})
