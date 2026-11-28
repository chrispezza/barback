import { describe, expect, it } from 'vitest'
import { shelfIndex, type Cocktail, type ShelfIndex } from '../api/types'
import { BarModel, cocktailResource, ingredientResource, sqliteBinaryCompare, type Endpoint } from '../../test/fixtures/upstream'
import { C, I, T, defaultWorld, type CocktailSeed, type WorldSeed } from '../../test/fixtures/world'
import {
  cardIngredients,
  countInWords,
  familyGap,
  familyGapLine,
  familyHoldsNoDrinks,
  familyNextStep,
  matchState,
  oneBottleAway,
  trimNearMiss,
  type MatchState,
} from './match'

// Card match state (frontend-spec §2 "Per-ingredient stock color", §7
// DrinkCard). Cocktails are built by the fixture builders in the shape Bar
// Assistant v5.15.3 emits (ADR-011): 'index' is GET /cocktails and /similar
// (Tonight, Index, "In the same vein"), 'show' is GET /cocktails/{id} (the
// Recipe, and the Classics roster, which reads each drink by slug).
//
// The index shape carries no in_shelf_as_* flags, so without the shelf a line
// a child brand or a substitute covers reads as missing on list cards
// (chrispezza/barback#20). The cases up to "list cards with the shelf" are
// read without it; where in_shelf and the line flags disagree, the server's
// in_shelf decides. "list cards with the shelf" pins what the screens paint.

const ENDPOINTS: Endpoint[] = ['index', 'show']

function drink(m: BarModel, id: number, endpoint: Endpoint): Cocktail {
  return cocktailResource(m, m.cocktail(id)!, endpoint)
}

interface Case {
  name: string
  cocktail: number
  /** Shelf edits on top of the default world. */
  add?: number[]
  remove?: number[]
  expected: Exclude<MatchState, 'none'>
}

function modelFor(c: Case): BarModel {
  const m = new BarModel(defaultWorld())
  for (const id of c.add ?? []) m.shelf.add(id)
  for (const id of c.remove ?? []) m.shelf.delete(id)
  return m
}

/** The same answer on either shape: no line depends on hierarchy or substitutes. */
const plainCases: Case[] = [
  { name: 'every line held is full', cocktail: C.daiquiri, expected: 'full' },
  {
    name: 'an optional line off the shelf still leaves it full',
    cocktail: C.whiskeySour, // egg white is optional
    expected: 'full',
  },
  { name: 'one required line missing is near', cocktail: C.negroni, expected: 'near' },
  {
    name: 'one required and one optional line missing is still near',
    cocktail: C.whiskeySour,
    remove: [I.lemonJuice],
    expected: 'near',
  },
  { name: 'two required lines missing is partial', cocktail: C.margarita, expected: 'partial' },
  { name: 'three required lines missing is partial', cocktail: C.espressoMartini, expected: 'partial' },
  {
    // The specified line is held exactly and the world has no descendant of
    // dark rum, so is_specified itself is not exercised here.
    name: 'an optional line off the shelf never counts, alongside a specified line',
    cocktail: C.darkNStormy, // dark rum is is_specified; lime is optional
    add: [I.darkRum, I.gingerBeer],
    remove: [I.limeJuice],
    expected: 'full',
  },
]

/** Show only: a line covered by a child brand or a substitute, which only the
 *  show shape flags, in a case where the upstream matcher agrees. */
const showCases: Case[] = [
  {
    name: 'a held child brand of the called ingredient makes it full',
    cocktail: C.penicillin, // calls Islay Scotch; the shelf holds Laphroaig 10
    add: [I.honeySyrup],
    expected: 'full',
  },
  {
    name: 'a held child brand leaves only the real gap, so it is near',
    cocktail: C.penicillin, // honey syrup missing
    expected: 'near',
  },
  {
    name: 'a held substitute makes it full',
    cocktail: C.mojito, // club soda lists Tonic as a substitute
    add: [I.mint],
    remove: [I.clubSoda],
    expected: 'full',
  },
]

describe('cardIngredients', () => {
  describe.each(ENDPOINTS)('on the %s shape', (endpoint) => {
    it('lists every line in recipe order with its name, stock and optional mark', () => {
      const m = new BarModel(defaultWorld())
      expect(cardIngredients(drink(m, C.whiskeySour, endpoint))).toEqual([
        { name: 'Bourbon whiskey', have: true, optional: false },
        { name: 'Lemon juice', have: true, optional: false },
        { name: 'Simple syrup', have: true, optional: false },
        { name: 'Egg white', have: false, optional: true },
      ])
    })

    it('marks a required line off the shelf as not had', () => {
      const m = new BarModel(defaultWorld())
      expect(cardIngredients(drink(m, C.negroni, endpoint))).toEqual([
        { name: 'Gin', have: true, optional: false },
        { name: 'Campari', have: false, optional: false },
        { name: 'Sweet vermouth', have: true, optional: false },
      ])
    })
  })

  it('marks a line a child brand covers as had, on the show shape', () => {
    const m = new BarModel(defaultWorld())
    const run = cardIngredients(drink(m, C.penicillin, 'show'))
    expect(run[0]).toEqual({ name: 'Islay Scotch', have: true, optional: false })
  })

  it('marks a line a substitute covers as had, on the show shape', () => {
    const m = new BarModel(defaultWorld())
    m.shelf.delete(I.clubSoda)
    const run = cardIngredients(drink(m, C.mojito, 'show'))
    expect(run.find((i) => i.name === 'Club soda')).toEqual({
      name: 'Club soda',
      have: true,
      optional: false,
    })
  })
})

describe('card match state', () => {
  describe.each(ENDPOINTS)('on the %s shape', (endpoint) => {
    it.each(plainCases)('$name', (c) => {
      const cocktail = drink(modelFor(c), c.cocktail, endpoint)
      // Guard: the case sits where the server's can-pour answer and the
      // counted lines agree.
      expect(cocktail.in_shelf).toBe(c.expected === 'full')
      expect(matchState(cocktail)).toBe(c.expected)
    })
  })

  describe('on the show shape, through the hierarchy and substitutes', () => {
    it.each(showCases)('$name', (c) => {
      const cocktail = drink(modelFor(c), c.cocktail, 'show')
      expect(cocktail.in_shelf).toBe(c.expected === 'full')
      expect(matchState(cocktail)).toBe(c.expected)
    })
  })
})

// One state per drink, whichever screen paints it (frontend-spec §7: DrinkCard
// takes one matchState vocabulary; chrispezza/barback#39). The Index, Classics
// and the Recipe's "In the same vein" can each be handed the same cocktail
// resource, and each paints it with matchState, which owes it one state:
// - full exactly when the server's matcher says it pours (`in_shelf`,
//   CocktailResource.php:133 at v5.15.3), the answer Tonight's count and the
//   family header already use (§2, §6);
// - otherwise from the required lines isStocked leaves uncovered: one is near,
//   two or three partial, four or more none, and none uncovered (only possible
//   where in_shelf and the line flags disagree, chrispezza/barback#20) partial.

interface SameDrinkCase {
  name: string
  cocktail: number
  /** The whole shelf, replacing the default world's. */
  shelf?: number[]
  /** Shelf additions on top of the default world. */
  add?: number[]
  /** What the fixture server answers for in_shelf, as a guard on the case. */
  inShelf: boolean
  expected: MatchState
}

function sameDrinkModel(c: SameDrinkCase): BarModel {
  const world = defaultWorld()
  if (c.shelf) world.shelf = [...c.shelf]
  const m = new BarModel(world)
  for (const id of c.add ?? []) m.shelf.add(id)
  return m
}

/** Same answer on either shape: no line depends on hierarchy or substitutes. */
const sameDrinkPlain: SameDrinkCase[] = [
  {
    name: 'four required lines missing is none',
    cocktail: C.mojito, // only the club soda held
    shelf: [I.clubSoda],
    inShelf: false,
    expected: 'none',
  },
  {
    name: 'five required lines missing is none',
    cocktail: C.mojito,
    shelf: [],
    inShelf: false,
    expected: 'none',
  },
  {
    name: 'three required lines missing is partial; the optional fourth never tips it to none',
    cocktail: C.whiskeySour, // egg white is optional
    shelf: [],
    inShelf: false,
    expected: 'partial',
  },
]

/** Where the server's in_shelf and the per-line flags disagree on one shape. */
const sameDrinkDisagreeing: (SameDrinkCase & { endpoint: Endpoint })[] = [
  {
    // The index shape carries no in_shelf_as_variant, so the Islay Scotch line
    // reads uncovered although the server credits Laphroaig 10 to it.
    name: 'the server says it pours, so it is full, on the index shape',
    cocktail: C.penicillin,
    add: [I.honeySyrup],
    endpoint: 'index',
    inShelf: true,
    expected: 'full',
  },
  {
    // The show shape flags a variant at any depth; the server's matcher does
    // not credit a grandchild to a mid-level ingredient (Scotch whisky).
    name: 'the server says it does not pour, so it is not full, on the show shape',
    cocktail: C.robRoy,
    endpoint: 'show',
    inShelf: false,
    expected: 'partial',
  },
  {
    name: 'nor is a two-line drink that every line reads as held, on the show shape',
    cocktail: C.bobbyBurns, // Scotch whisky and sweet vermouth
    endpoint: 'show',
    inShelf: false,
    expected: 'partial',
  },
]

describe('one match state per drink, on every screen', () => {
  describe.each(ENDPOINTS)('on the %s shape', (endpoint) => {
    it.each(sameDrinkPlain)('$name', (c) => {
      const cocktail = drink(sameDrinkModel(c), c.cocktail, endpoint)
      expect(cocktail.in_shelf).toBe(c.inShelf)
      expect(matchState(cocktail)).toBe(c.expected)
    })
  })

  it.each(sameDrinkDisagreeing)('$name', (c) => {
    const cocktail = drink(sameDrinkModel(c), c.cocktail, c.endpoint)
    expect(cocktail.in_shelf).toBe(c.inShelf)
    expect(matchState(cocktail)).toBe(c.expected)
  })
})

// List cards with the shelf (chrispezza/barback#20). Every list card is painted
// from the index shape (GET /cocktails, /similar), which carries the exact
// in_shelf only, so the screens hand cardIngredients and matchState the shelf
// as useShelf reads it. A line a held brand covers by the upstream matcher's
// rule (its direct parent or its root, CocktailService.php 281-288) then reads
// as held, as it does on the Recipe screen.

/** The shelf as useShelf receives it: GET /ingredients?filter[on_shelf]=true. */
function shelfOf(m: BarModel): ShelfIndex {
  return shelfIndex([...m.shelf].map((id) => ingredientResource(m, id, 'index')))
}

describe('list cards with the shelf, on the index shape', () => {
  it('paint a parent-called line a held brand covers as had', () => {
    // Penicillin calls Islay Scotch; the default shelf holds Laphroaig 10.
    const m = new BarModel(defaultWorld())
    expect(cardIngredients(drink(m, C.penicillin, 'index'), shelfOf(m))).toEqual([
      { name: 'Islay Scotch', have: true, optional: false },
      { name: 'Lemon juice', have: true, optional: false },
      { name: 'Honey syrup', have: false, optional: false },
    ])
  })

  it('name no missing bottle on a drink the server pours', () => {
    const m = new BarModel(defaultWorld())
    m.shelf.add(I.honeySyrup)
    const penicillin = drink(m, C.penicillin, 'index')
    expect(penicillin.in_shelf).toBe(true)
    expect(matchState(penicillin, shelfOf(m))).toBe('full')
    expect(cardIngredients(penicillin, shelfOf(m)).filter((i) => !i.have && !i.optional)).toEqual([])
  })

  it('count only the real gap, so a drink one bottle away reads near', () => {
    // Honey syrup is the one bottle the Penicillin lacks.
    const m = new BarModel(defaultWorld())
    const penicillin = drink(m, C.penicillin, 'index')
    expect(penicillin.in_shelf).toBe(false)
    expect(matchState(penicillin, shelfOf(m))).toBe('near')
  })

  it('count a child brand of every parent a drink calls', () => {
    // London dry gin in place of Gin: Gimlet, Negroni, Gin Tonic and Martini
    // call Gin, its direct parent.
    const world = defaultWorld()
    world.shelf = [...world.shelf.filter((id) => id !== I.gin), I.londonDryGin]
    const m = new BarModel(world)
    const shelf = shelfOf(m)
    expect(matchState(drink(m, C.gimlet, 'index'), shelf)).toBe('full')
    expect(matchState(drink(m, C.ginTonic, 'index'), shelf)).toBe('full')
    expect(cardIngredients(drink(m, C.negroni, 'index'), shelf)).toEqual([
      { name: 'Gin', have: true, optional: false },
      { name: 'Campari', have: false, optional: false },
      { name: 'Sweet vermouth', have: true, optional: false },
    ])
    expect(matchState(drink(m, C.negroni, 'index'), shelf)).toBe('near')
  })

  // The list card and the Recipe screen paint a drink the same way wherever the
  // matcher and the show shape's any-depth variant flag agree. They disagree on
  // a line calling an intermediate ancestor of a held brand (Rob Roy and Bobby
  // Burns call Scotch whisky, two levels above Laphroaig 10): which one wins is
  // the open decision in chrispezza/barback#20, so those two are left out.
  const undecided = new Set<number>([C.robRoy, C.bobbyBurns])
  const shelves: [string, number[]][] = [
    ['the default shelf', defaultWorld().shelf],
    ['the default shelf and honey syrup', [...defaultWorld().shelf, I.honeySyrup]],
    ['London dry gin in place of Gin', [...defaultWorld().shelf.filter((id) => id !== I.gin), I.londonDryGin]],
  ]

  it.each(shelves)('paint every drink as the Recipe screen does, on %s', (_name, held) => {
    const world = defaultWorld()
    world.shelf = [...held]
    const m = new BarModel(world)
    const shelf = shelfOf(m)
    for (const seed of m.world.cocktails.filter((c) => !undecided.has(c.id))) {
      const index = drink(m, seed.id, 'index')
      const show = drink(m, seed.id, 'show')
      expect(cardIngredients(index, shelf), seed.name).toEqual(cardIngredients(show, shelf))
      expect(matchState(index, shelf), seed.name).toBe(matchState(show, shelf))
    }
  })
})

// A list card for a drink the server pours (frontend-spec §2 "Per-ingredient
// stock color", §7 DrinkCard; chrispezza/barback#20). The index shape carries
// no substitute flag, and the shelf cannot stand in for one: a substitute
// belongs to the recipe line, not to the bottle. But `in_shelf` is the
// server's matcher (CocktailResource.php:133, CocktailService.php:255-311 at
// v5.15.3), which counts a required line held exactly, through a substitute,
// or through a child brand, and says the drink pours only when it has counted
// every required line. So on a drink that pours no required line is missing,
// whatever the line flags say; an optional line, which the matcher skips,
// keeps its own stock. A drink that does not pour is painted from its lines
// alone, as above: what wins where those disagree is #20's open decision.

/** The Mojito topped with Tonic: its club soda line lists Tonic as a
 *  substitute, and the shelf holds Tonic and Mint but no Club soda. */
function mojitoOnTonic(): BarModel {
  const m = new BarModel(defaultWorld())
  m.shelf.delete(I.clubSoda)
  m.shelf.add(I.mint)
  return m
}

describe('a list card for a drink the server pours, on the index shape', () => {
  it('names no missing bottle when a held substitute covers a line', () => {
    const m = mojitoOnTonic()
    const mojito = drink(m, C.mojito, 'index')
    // Guard: the server pours it, and the index line alone cannot say how.
    expect(mojito.in_shelf).toBe(true)
    expect(mojito.ingredients.find((e) => e.ingredient.id === I.clubSoda)).toMatchObject({ in_shelf: false })
    expect(mojito.ingredients.find((e) => e.ingredient.id === I.clubSoda)).not.toHaveProperty('in_shelf_as_substitute')
    expect(cardIngredients(mojito, shelfOf(m))).toEqual([
      { name: 'White rum', have: true, optional: false },
      { name: 'Lime juice', have: true, optional: false },
      { name: 'Simple syrup', have: true, optional: false },
      { name: 'Mint', have: true, optional: false },
      { name: 'Club soda', have: true, optional: false },
    ])
    expect(matchState(mojito, shelfOf(m))).toBe('full')
  })

  it('paints it as the Recipe screen does', () => {
    const m = mojitoOnTonic()
    expect(cardIngredients(drink(m, C.mojito, 'index'), shelfOf(m))).toEqual(
      cardIngredients(drink(m, C.mojito, 'show'), shelfOf(m)),
    )
  })

  // Tonight and the Index paint their cards before useShelf answers.
  const penicillinOnLaphroaig = () => {
    // Laphroaig 10 stands for the Penicillin's Islay Scotch.
    const m = new BarModel(defaultWorld())
    m.shelf.add(I.honeySyrup)
    return m
  }
  it.each([
    ['the Mojito topped with Tonic', C.mojito, mojitoOnTonic],
    ['the Penicillin on Laphroaig 10', C.penicillin, penicillinOnLaphroaig],
  ] as const)('names no missing bottle before the shelf has been read either: %s', (_name, cocktail, model) => {
    const card = drink(model(), cocktail, 'index')
    expect(card.in_shelf).toBe(true)
    expect(cardIngredients(card).filter((i) => !i.have && !i.optional)).toEqual([])
    expect(matchState(card)).toBe('full')
  })

  it('keeps an optional line its own stock: the matcher skips it', () => {
    // The Whiskey Sour pours with its optional egg white off the shelf.
    const m = new BarModel(defaultWorld())
    const sour = drink(m, C.whiskeySour, 'index')
    expect(sour.in_shelf).toBe(true)
    expect(cardIngredients(sour, shelfOf(m)).find((i) => i.name === 'Egg white')).toEqual({
      name: 'Egg white',
      have: false,
      optional: true,
    })
  })
})

// The one bottle a near-miss card names (frontend-spec §6 Journey 1: "Near-miss
// cards convert directly to the shopping list"). Tonight lists it from the card
// on a tap, so it is exactly the bottle the card's missing-line names, "One
// bottle away: Campari": the card's only required line not held as
// cardIngredients paints it. A card that names none, a drink the server pours
// and also counts one bottle away (chrispezza/barback#19), or that names more
// than one, has no one bottle to list.

describe('the one bottle a near-miss card names', () => {
  it('is the bottle on its missing-line: the Negroni waits on Campari', () => {
    const m = new BarModel(defaultWorld())
    const negroni = drink(m, C.negroni, 'index')
    // Guard: the server counts it one bottle away.
    expect(m.missingIngredients(m.cocktail(C.negroni)!)).toBe(1)
    expect(oneBottleAway(negroni, shelfOf(m))).toMatchObject({ id: I.campari, name: 'Campari' })
  })

  it('is the same before the shelf has been read', () => {
    const m = new BarModel(defaultWorld())
    expect(oneBottleAway(drink(m, C.negroni, 'index'))).toMatchObject({ id: I.campari, name: 'Campari' })
  })

  it('is none on a drink the server pours with an optional line off the shelf: the Whiskey Sour', () => {
    const m = new BarModel(defaultWorld())
    const sour = drink(m, C.whiskeySour, 'index')
    // Guard: the server counts it both ways (chrispezza/barback#19).
    expect(sour.in_shelf).toBe(true)
    expect(m.missingIngredients(m.cocktail(C.whiskeySour)!)).toBe(1)
    expect(oneBottleAway(sour, shelfOf(m))).toBeUndefined()
    expect(oneBottleAway(sour)).toBeUndefined()
  })

  it('is none on a drink the server pours with a substitute standing in: the Mojito topped with Tonic', () => {
    const m = mojitoOnTonic()
    const mojito = drink(m, C.mojito, 'index')
    expect(mojito.in_shelf).toBe(true)
    expect(m.missingIngredients(m.cocktail(C.mojito)!)).toBe(1)
    expect(oneBottleAway(mojito, shelfOf(m))).toBeUndefined()
  })

  it('is none when the card names two: the Margarita', () => {
    const m = new BarModel(defaultWorld())
    expect(oneBottleAway(drink(m, C.margarita, 'index'), shelfOf(m))).toBeUndefined()
  })

  it('never counts an optional line: the Whiskey Sour without its lemon juice waits on lemon juice alone', () => {
    const m = new BarModel(defaultWorld())
    m.shelf.delete(I.lemonJuice)
    expect(oneBottleAway(drink(m, C.whiskeySour, 'index'), shelfOf(m))).toMatchObject({
      id: I.lemonJuice,
      name: 'Lemon juice',
    })
  })

  const shelves: [string, number[]][] = [
    ['the default shelf', defaultWorld().shelf],
    ['the default shelf without Gin', defaultWorld().shelf.filter((id) => id !== I.gin)],
    ['London dry gin in place of Gin', [...defaultWorld().shelf.filter((id) => id !== I.gin), I.londonDryGin]],
  ]

  it.each(shelves)('is what the card names, for every drink, on %s', (_name, held) => {
    const world = defaultWorld()
    world.shelf = [...held]
    const m = new BarModel(world)
    for (const shelf of [shelfOf(m), undefined]) {
      for (const seed of m.world.cocktails) {
        const card = drink(m, seed.id, 'index')
        const named = cardIngredients(card, shelf).filter((i) => !i.have && !i.optional)
        const line = named.length === 1 ? card.ingredients.find((e) => e.ingredient.name === named[0]?.name) : undefined
        expect(oneBottleAway(card, shelf), seed.name).toEqual(line?.ingredient)
      }
    }
  })
})

// What opens a family where nothing pours (frontend-spec §6 Journey 2,
// "Family-aware empty states ... come from this journey's gap data";
// chrispezza/barback#74). The family's drinks are read as the screens read
// them: the index shape, every drink carrying the family's tag, in the
// server's name order (GET /cocktails?filter[tag_id]=…).

/** A family's drinks as the tag-filtered index read returns them. */
function familyOf(m: BarModel, tagId: number): Cocktail[] {
  return m.world.cocktails
    .filter((c) => c.tagIds?.includes(tagId))
    .sort((a, b) => sqliteBinaryCompare(a.name, b.name))
    .map((c) => cocktailResource(m, c, 'index'))
}

/** A drink of one family, built from the world's own ingredients. */
function seed(id: number, name: string, tagId: number, ingredients: number[]): CocktailSeed {
  return {
    id,
    name,
    tagIds: [tagId],
    lines: ingredients.map((ingredientId) => ({ ingredientId, amount: 30, units: 'ml' })),
    instructions: 'Stir.',
  }
}

/**
 * The default bar, without the staples spirit-forward drinks lean on, plus a
 * Boulevardier, and with the Martini moved out of the family: nothing in it
 * pours or is one bottle away, and two drinks wait on the same two bottles.
 *
 *   Boulevardier   Campari, Sweet vermouth             (bourbon held)
 *   Manhattan      Rye, Sweet vermouth, Angostura
 *   Negroni        Campari, Sweet vermouth             (gin held)
 *   Old Fashioned  Simple syrup, Angostura             (bourbon held)
 *   Rob Roy        Scotch, Sweet vermouth, Angostura   (Laphroaig 10 is no Scotch's child)
 */
function spiritForwardWorld(): WorldSeed {
  const w = defaultWorld()
  w.shelf = w.shelf.filter((id) => id !== I.sweetVermouth && id !== I.simpleSyrup && id !== I.angostura)
  w.cocktails.push(seed(16, 'Boulevardier', T.spiritForward, [I.bourbon, I.campari, I.sweetVermouth]))
  const martini = w.cocktails.find((c) => c.id === C.martini)
  if (martini) martini.tagIds = []
  return w
}

const names = (gap: ReturnType<typeof familyGap>) => gap?.bottles.map((b) => b.name)

describe('what opens a family where nothing pours', () => {
  it('names the bottles two drinks wait on alone, the most common gap first, and counts both', () => {
    const m = new BarModel(spiritForwardWorld())
    const drinks = familyOf(m, T.spiritForward)
    // Guard: nothing in the family pours.
    expect(drinks.filter((d) => d.in_shelf)).toEqual([])
    const gap = familyGap(drinks, shelfOf(m))
    // Sweet vermouth: four drinks wait on it; Campari: two.
    expect(names(gap)).toEqual(['Sweet vermouth', 'Campari'])
    expect(gap?.opens).toBe(2)
    expect(gap && familyGapLine(gap, 'spirit-forward drinks')).toBe(
      'Add Sweet vermouth and Campari and two spirit-forward drinks open up.',
    )
  })

  it('names the bottles of the one drink in reach, in recipe order where none is more common', () => {
    // The default dessert family: the Espresso Martini, three bottles away.
    const m = new BarModel(defaultWorld())
    const gap = familyGap(familyOf(m, T.dessert), shelfOf(m))
    expect(names(gap)).toEqual(['Vodka', 'Coffee liqueur', 'Espresso'])
    expect(gap?.opens).toBe(1)
    expect(gap && familyGapLine(gap, 'dessert drinks')).toBe(
      'Add Vodka, Coffee liqueur and Espresso and one dessert drink opens up.',
    )
  })

  it('takes the fewest bottles first: one that opens a drink before two that open more', () => {
    // Gin alone: the Gin Tonic waits on Tonic; the Dark 'n' Stormy on two.
    const world = defaultWorld()
    world.shelf = [I.gin]
    const m = new BarModel(world)
    const gap = familyGap(familyOf(m, T.highball), shelfOf(m))
    expect(names(gap)).toEqual(['Tonic'])
    expect(gap && familyGapLine(gap, 'highballs')).toBe('Add Tonic and one highball opens up.')
  })

  it('among as few bottles, takes the set that opens the most drinks over the more common one', () => {
    // Vodka and Espresso open two drinks. Coffee liqueur is the more common
    // gap (four drinks), but with Campari it opens one.
    const world = defaultWorld()
    world.shelf = []
    world.cocktails = [
      seed(31, 'A', T.tiki, [I.vodka, I.espresso]),
      seed(32, 'B', T.tiki, [I.vodka, I.espresso]),
      seed(33, 'C', T.tiki, [I.coffeeLiqueur, I.campari]),
      seed(34, 'D', T.tiki, [I.coffeeLiqueur, I.tequila, I.cognac]),
      seed(35, 'E', T.tiki, [I.coffeeLiqueur, I.tequila, I.cognac]),
      seed(36, 'F', T.tiki, [I.coffeeLiqueur, I.tequila, I.cognac]),
    ]
    const m = new BarModel(world)
    const gap = familyGap(familyOf(m, T.tiki))
    expect(names(gap)).toEqual(['Vodka', 'Espresso'])
    expect(gap?.opens).toBe(2)
  })

  it('names the bottle a held brand leaves missing, never the parent the brand covers', () => {
    // Laphroaig 10 and lemon juice: the Penicillin's Islay Scotch is covered by
    // its child brand, so it waits on honey syrup alone (chrispezza/barback#20).
    const world = defaultWorld()
    world.shelf = [I.laphroaig10, I.lemonJuice]
    const m = new BarModel(world)
    const drinks = familyOf(m, T.sour)
    expect(names(familyGap(drinks, shelfOf(m)))).toEqual(['Honey syrup'])
    expect(familyNextStep(drinks, shelfOf(m), 'sours')).toBe('Add Honey syrup and one sour opens up.')
    // Without the shelf the card flags alone would name the parent the brand
    // covers: why the screens wait for the shelf.
    expect(names(familyGap(drinks))).not.toEqual(['Honey syrup'])
  })

  it('never names an optional line', () => {
    // Bourbon and lemon juice: the Whiskey Sour waits on simple syrup; its egg
    // white is optional.
    const world = defaultWorld()
    world.shelf = [I.bourbon, I.lemonJuice]
    const m = new BarModel(world)
    const gap = familyGap(familyOf(m, T.sour), shelfOf(m))
    expect(names(gap)).toEqual(['Simple syrup'])
    expect(gap?.opens).toBe(1)
  })

  it('passes over a drink that pours, and names what the rest wait on', () => {
    // The default sours: three pour; the Penicillin waits on honey syrup, the
    // Margarita on tequila and Cointreau.
    const m = new BarModel(defaultWorld())
    expect(names(familyGap(familyOf(m, T.sour), shelfOf(m)))).toEqual(['Honey syrup'])
  })

  it('names nothing when every drink pours', () => {
    const world = defaultWorld()
    world.shelf.push(I.honeySyrup, I.tequila, I.cointreau)
    const m = new BarModel(world)
    const drinks = familyOf(m, T.sour)
    expect(drinks.every((d) => d.in_shelf)).toBe(true)
    expect(familyGap(drinks, shelfOf(m))).toBeUndefined()
    expect(familyNextStep(drinks, shelfOf(m), 'sours')).toBeUndefined()
  })

  it('says a family that holds no drinks points at another family', () => {
    const m = new BarModel(defaultWorld())
    expect(familyOf(m, T.tiki)).toEqual([])
    expect(familyNextStep([], shelfOf(m), 'tiki drinks')).toBe(familyHoldsNoDrinks('tiki drinks'))
    expect(familyHoldsNoDrinks('tiki drinks')).toBe('The index holds no tiki drinks yet — pick another family.')
  })
})

describe('a count in the empty state’s words', () => {
  it.each([
    [1, 'one'],
    [2, 'two'],
    [12, 'twelve'],
    [19, 'nineteen'],
    [20, 'twenty'],
    [21, 'twenty-one'],
    [99, 'ninety-nine'],
    [100, '100'],
  ])('%i is %s', (n, words) => {
    expect(countInWords(n)).toBe(words)
  })
})

// The server's one-bottle-away set (filter[missing_ingredients]=1) is a
// candidate set the client trims (maintainer decision on chrispezza/barback#19):
// a candidate the server also pours, or whose card names no missing required
// line, is not one bottle away, and the count is what is left.
describe('the one-bottle-away candidates the client keeps (chrispezza/barback#19)', () => {
  /** The server's candidates, in the index shape, as GET /cocktails?filter[missing_ingredients]=1 returns them. */
  function candidates(m: BarModel): Cocktail[] {
    return m.world.cocktails.filter((c) => m.missingIngredients(c) === 1).map((c) => cocktailResource(m, c, 'index'))
  }
  const names = (cs: readonly Cocktail[]) => cs.map((c) => c.name).sort()

  it('drops a drink the server also pours through an optional line', () => {
    // The default shelf: the Whiskey Sour pours without its optional egg white,
    // and missing_ingredients counts the egg white, so it is a candidate too.
    const m = new BarModel(defaultWorld())
    const all = candidates(m)
    expect(names(all)).toContain('Whiskey Sour')
    expect(names(trimNearMiss(all, shelfOf(m)))).not.toContain('Whiskey Sour')
  })

  it('drops a drink the server pours through a substitute', () => {
    const m = mojitoOnTonic()
    const all = candidates(m)
    expect(names(all)).toContain('Mojito')
    expect(names(trimNearMiss(all, shelfOf(m)))).not.toContain('Mojito')
  })

  it('keeps every candidate whose card names exactly one missing bottle', () => {
    const m = new BarModel(defaultWorld())
    const kept = trimNearMiss(candidates(m), shelfOf(m))
    expect(kept.length).toBeGreaterThan(0)
    for (const c of kept) expect(oneBottleAway(c, shelfOf(m)), c.name).toBeDefined()
    expect(names(kept)).toEqual(
      names(candidates(m).filter((c) => !c.in_shelf && oneBottleAway(c, shelfOf(m)) !== undefined)),
    )
  })

  it('keeps the server’s order', () => {
    const m = new BarModel(defaultWorld())
    const all = candidates(m)
    const kept = trimNearMiss(all, shelfOf(m))
    expect(kept.map((c) => c.id)).toEqual(all.filter((c) => kept.includes(c)).map((c) => c.id))
  })
})
