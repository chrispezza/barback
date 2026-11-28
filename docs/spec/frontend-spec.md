# Barback frontend spec

Grounded in the pinned Bar Assistant **v5.15.3** OpenAPI contract (ADR-001).
Every endpoint referenced below was verified against `docs/openapi-generated.yaml`
in the reference clone at tag `v5.15.3`. Visual layer is defined by
[The Back Bar](../design/the-back-bar.md); this spec covers structure, data,
and behavior only.

## 1. Screens & routes

| Route | Screen | Purpose |
|---|---|---|
| `/shelf` | **Shelf** | Inventory: what's in the bar, add/remove bottles |
| `/tonight` | **Tonight** | Dashboard: pour now + near misses + the buy list |
| `/first-pours` | **Classics** | Aspiration roster: favorite a classic, queue its missing bottles |
| `/drinks` | **Index** | Full recipe index, family filter bar, search, favorites |
| `/drinks/:slug` | **Recipe** | Ratio device + recipe detail with stock coloring |
| `/login` | Auth | Token acquisition |

Shelf and Tonight are the two system-validation screens from the design spec.
The shopping list renders inside Tonight (design: "actionable gap"), not as its
own top-level route.

## 2. API-to-screen mapping

All requests carry `Authorization: Bearer <token>`, `Accept: application/json`,
and the `Bar-Assistant-Bar-Id` header (bar id 1 in the seeded instance).

### Bootstrap (app start)

| Call | Purpose |
|---|---|
| `POST /auth/login` | Get token (stored per ADR-003; single-user home-lab) |
| `GET /profile` | User id (needed for all `/users/{id}/*` calls), memberships |
| `GET /bars/{id}` | `search_host` + `search_token` for Meilisearch (ADR-004) |

### Shelf

| Interaction | Call |
|---|---|
| List my shelf | `GET /ingredients?filter[on_shelf]=true` |
| All ingredients (picker) | `GET /ingredients` (paginated) / Meilisearch for type-ahead |
| Add to shelf (chip toggle) | `POST /users/{id}/ingredients/batch-store` |
| Remove from shelf | `POST /users/{id}/ingredients/batch-delete` |
| Bottle detail row | `GET /ingredients/{id}` (+ `/extra` for "unlocks N") |

### Tonight

| Section | Call |
|---|---|
| "14 DRINKS" (can make) | `GET /cocktails?filter[on_shelf]=true` |
| "ONE BOTTLE AWAY · 6" | `GET /cocktails?filter[missing_ingredients]=1` |
| Shopping list items | `GET /users/{id}/shopping-list` |
| "unlocks 4" per item | `GET /ingredients/{id}/extra` |
| Add gap to list | `POST /users/{id}/shopping-list/batch-store` |
| Check-off → shelf | `POST /users/{id}/ingredients/batch-store` + `POST /users/{id}/shopping-list/batch-delete` (sequenced; see §5) |
| Restock suggestions | `GET /users/{id}/ingredients/recommend` with the `Bar-Assistant-Bar-Id` header (secondary, below the fold). It ranks against the user shelf, which is the shelf Barback reads and writes; the `/bars/{id}` route ranks against the bar shelf, which Barback never writes |

The can-make set is **server-computed**. The near-miss set is the server's
**candidates, trimmed by the client**: upstream's `missing_ingredients` counts
optional lines and exact matches only (`CocktailQueryFilter.php:224-235` at
v5.15.3), so it also returns drinks the matcher pours through an optional line,
a substitute or a child brand, and counts a drink one bottle away whose other
line is held through a child brand as 2. The client reads the candidates
upstream counts one **and two** lines away, drops any that pours (`in_shelf`)
or whose card names no single missing required line, and every one-bottle-away
count (the section, the status line, the §6 family summary) is the trimmed
count of the candidates read. Maintainer decisions on #19 and #219 (option 1).
`missing_ingredients` composes with `tag_id`, so family filtering applies to
Tonight sections natively.

### Index / Recipe

| Interaction | Call |
|---|---|
| Browse + family filter | `GET /cocktails?filter[tag_id]=<family tag ids>` (paginated) |
| Search-as-you-type | Meilisearch direct with `search_token` (ADR-004) |
| Recipe detail | `GET /cocktails/{id}` (`include=ingredients` variants as needed) |
| Per-ingredient stock color | by the upstream matcher's rule, so no screen paints a drink's lines stocked while the server says it doesn't pour: a line is stocked when held exactly (`in_shelf`), through a substitute or complex ingredient (`_as_substitute` / `_as_complex_ingredient`, show only), or, when it isn't `is_specified`, when a held ingredient's **direct parent or root** is the line's ingredient (read off the shelf's `materialized_path`). The matcher credits no intermediate ancestor (`CocktailService.php:281-288` at v5.15.3); show's `in_shelf_as_variant` reaches any depth, so the client uses it only while the shelf isn't known. Maintainer decision on #20, (a) |
| Favorite | `POST /cocktails/{id}/toggle-favorite` |
| Similar drinks | `GET /cocktails/{id}/similar` |

## 3. Families & ratio data (ADR-002 contract)

### Family tags

Five tags in Bar Assistant named with a reserved prefix so editorial tags never
collide with user tags: `family:sour`, `family:spirit-forward`, `family:highball`,
`family:tiki`, `family:dessert` *(final taxonomy is Chris's call — prefix and
mechanism are the contract, names are content)*.

- Created and assigned via `POST /tags` / `PUT /cocktails/{id}` by an idempotent
  script in `scripts/` (extends the seed flow).
- The client fetches `GET /tags` at bootstrap, selects `family:*` tags, and maps
  them to the segmented filter bar in declared display order.

### Ratio templates (client-owned, typed)

```ts
interface RatioPart {
  value: string;          // display form: "2", "¾" — string, not float
  label: string;          // "SPIRIT", "CITRUS", "SWEET"
}

interface RatioTemplate {
  cocktailSlug: string;   // Bar Assistant cocktail slug (join key)
  parts: RatioPart[];     // 2–4 parts per the design system
}

interface FamilyDef {
  tag: string;            // "family:sour" — must match the API tag exactly
  displayName: string;    // "SOUR" (rendered in caps utility voice)
  order: number;          // segmented-bar position
  canonicalRatio: RatioPart[]; // the family's skeleton, shown in the family header
  blurb: string;          // one line, italic Caslon, editorial voice
}
```

Stored in `src/data/ratios.ts` and `src/data/families.ts`. Joins happen in
query `select`s. The taxonomy is **data-driven**: family count and names are a
content edit to `families.ts` plus a tag-script rerun, never a refactor.

Rules:

- **Partition, not labels**: the tag script assigns exactly one `family:` tag
  per cocktail. Untagged drinks appear only under "All".
- **Dev-mode reports** (ADR-002 validation): ratio templates whose slug matches
  no cocktail; cocktails with zero or multiple `family:` tags.

## 4. State management (ADR-003)

TanStack Query with query keys scoped by bar:

- `['shelf']` — on-shelf ingredient list
- `['cocktails', filters]` — index and Tonight sections (near-miss = `{missing: 1}`)
- `['shopping-list']`
- `['cocktail', slug]`
- `['tags']`, `['profile']`, `['bar']` — bootstrap, long stale time

Shelf/shopping mutations invalidate `['shelf']`, `['shopping-list']`, and all
`['cocktails', *]` — can-make and near-miss are server-derived from shelf state,
so they must refetch after any shelf change.

## 5. Interaction rules

- **Chip toggle is optimistic**: flip UI state immediately, fire batch-store /
  batch-delete, roll back on error (design: 150–200 ms state motion; API
  latency must not gate the flip).
- **Check-off (shopping → shelf)** is two calls; run batch-store first, and on
  success batch-delete from the list. If the delete fails the item appears in
  both places — harmless, visible, self-healing on next sync. Never the reverse
  order (item vanishing entirely is data loss from the user's view).
- **Search degrades**: if Meilisearch is unreachable, type-ahead disables and
  Index falls back to `filter[name]` REST queries (ADR-004 consequence).
- **Empty states are directive** (design system §Empty states): Tonight with an
  empty shelf says what to add, wired from `users/{id}/ingredients/recommend`.

## 6. Filters & user journeys

### Filter mechanics

- The family bar is **single-select** (All + families). Multi-select is
  rejected: families are mutually exclusive template lenses, and the family
  header (below) cannot render two skeletons at once.
- **One primary axis per screen.** Tonight's axis is stock state (can-make /
  one-away sections); family refines it. Index's axis is family; stock state
  appears only as per-drink coloring, never a second filter bank.
- Family selection lives in the URL (`?family=sour`) and **persists across
  Tonight ↔ Index navigation** — "I feel like a sour tonight" spans both.

### Family header

Selecting a family renders, above results, the family's `canonicalRatio` as a
ratio device plus a stock summary line:

> **2 : ¾ : ¾ / SPIRIT · CITRUS · SWEET** — You can pour 8 of 23 sours · 6 are
> one bottle away.

Counts come from two `tag_id`-filtered queries (`on_shelf=true` and
`missing_ingredients=1`) using response pagination totals; no extra client
computation.

### Journeys

1. **Tonight (stock-first):** open → can-make count → optionally narrow by
   family → drink → recipe led by its ratio device. Near-miss cards convert
   directly to the shopping list.
2. **Template-first browsing:** Index → pick family → family header teaches the
   skeleton → drinks with stock coloring → the family's near-misses show what
   unlocks more of it. Family-aware empty states ("Add a citrus and a
   sweetener") come from this journey's gap data.
3. **Shopping (leverage-first):** items ranked by unlock count, annotated by
   family ("unlocks 4 sours, 2 tiki" — group `/ingredients/{id}/extra` results
   by family tag). Check-off moves the bottle to the shelf and refreshes all
   counts.

## 7. Component contracts

Typed props for the design system's build-order inventory (states per the
design doc; all interactive elements keyboard-operable, focus-visible 2px brass
outline):

1. `IngredientChip { ingredient, state: 'default' | 'in-shelf' | 'disabled', onToggle }`
2. `ShelfRow { ingredient, bottle?: { brand, remainingFraction }, onRemove }` — fraction text, never a progress bar
3. `DrinkCard { cocktail, matchState: 'full' | 'partial' | 'near-miss' | 'none' }` — per-ingredient stock coloring from the cocktail resource
4. `MatchHeader { count, label }` — fleuron dividers
5. `ShoppingListItem { ingredient, unlocks: number, onCheckOff }`
6. `RatioDevice { parts: RatioPart[] }` — leads every recipe view
7. `FamilyBar { families: FamilyDef[], active: string | null, onSelect }` — segmented, single-select, caps utility voice; arrow-key navigation
8. `FamilyHeader { family: FamilyDef, canMake: number, total: number, nearMiss: number }` — canonical ratio device + stock summary (§6)
9. `SearchField`, 10. empty states, 11. `QuantityStepper` / `ModalFrame` / `Toast`

## 8. Open items (deliberately deferred)

- Final family taxonomy names and canonical ratios (content decision — a
  `families.ts` edit plus tag-script rerun; five-segment placeholder until
  Chris curates).
- Bottle-level "volume remaining" has no upstream field; candidate homes:
  user ingredient note or price/inventory records. Resolve when Shelf rows
  gain bottle detail (post-MVP).
- Offline write-sync (queued mutations) — see ADR-007; deferred until
  Barback has users who won't run a VPN.

## 9. Shipped since this spec was cut

This document is the v1 contract; the surfaces below landed after it and are
governed by the referenced ADRs rather than retrofitted sections above.

- **Tonight as dashboard**: whole-bar status line; grid order puts the buy
  list above the near-miss stack on one column; "The list" heading is now
  **To buy**.
- **Purchasing intelligence** (ADR-008): Buy next card, favorites-gap group,
  par-staple standing orders with auto-queue and row attribution, per-row
  drop, free-form add, printable list.
- **Classics roster** (`/first-pours`) and nav role hints; brand mark links
  home.
- **Installable PWA + offline posture** (ADR-007): manifest/icons, shell
  cache worker, stamped list snapshot, safe-area and iOS text-inflation
  fixes.
- **Cocktail search** on the Index (Meilisearch `cocktails` index, REST
  fallback per ADR-004); favorites filter (`filter[favorites]`).
- **Recipe screen**: favorite toggle, similar drinks, per-ingredient
  "+ List", back affordance, quiet loading/error voices (`ErrorLine`).
- **Shelf ledger**: rows grouped by root ancestor via `materialized_path`;
  always-visible remove (touch-reachable).
- **Hierarchy-aware brands**: brand-level child ingredients (e.g. Laphroaig
  10 under Islay Scotch) count toward parent-called recipes; list rows say
  what a zero-unlock bottle builds toward ("in 12 drinks as Islay Scotch").
