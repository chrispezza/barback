import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { useLocation } from 'preact-iso';
import { Button } from '@ds/core/Button';
import { DrinkCard } from '@ds/drinks/DrinkCard';
import { MatchHeader } from '@ds/drinks/MatchHeader';
import { EmptyState } from '@ds/feedback/EmptyState';
import { SearchField } from '@ds/forms/SearchField';
import { IngredientChip } from '@ds/inventory/IngredientChip';
import {
  readListSnapshot,
  snapshotStamp,
  useBarId,
  useBars,
  useCheckOff,
  useCocktails,
  useIngredientUnlocks,
  useProfile,
  useRecommendations,
  useShelf,
  useShoppingList,
  useShoppingMutation,
  useStaples,
} from '../api/queries';
import { shelfIndex, type RecommendedIngredient, type ShelfIndex } from '../api/types';
import { useIngredientSearch } from '../api/search';
import { unlessFailed, useFamilyDrinks, useUnlockCounts, type FamilyDrinks } from '../api/unlocks';
import { FamilyPicker, focusAllFamilies, useActiveFamily } from '../components/FamilyPicker';
import { ErrorLine } from '../components/ErrorLine';
import { headingTargets, screenTargets, useFocusOnLeave } from '../components/focus';
import { showToast } from '../components/toasts';
import { ShoppingRow } from '../components/ShoppingRow';
import {
  buyNextGroups,
  favoriteGaps,
  forgetQueued,
  forgetRestocked,
  queuedThisSession,
  rankFavoriteNeeds,
  rankList,
  rememberDropped,
  rememberListed,
  rememberQueued,
  restockSuggestions,
  staplesToQueue,
} from '../data/buy-next';
import { NEAR_MISS_READ, cardIngredients, familyNextStep, oneBottleAway, trimNearMiss } from '../data/match';
import { STAPLE_SLUGS } from '../data/staples';
import { useDebounced } from '../hooks';

/** On one column the pour stack is capped; this many cards show before "Show all". */
const POUR_PREVIEW = 4;

// A list action is held while a list write is out with aria-disabled, never
// disabled: Chromium blurs a focused button that gains the disabled attribute,
// and the focus does not come back when it is removed (ADR-003 Consequences:
// focus handled deliberately; chrispezza/barback#159). aria-disabled does not
// stop a press, so the press is turned away where it lands (listIt, the
// chips). The design system's Button styles only :disabled, so a held action
// still looks live: chrispezza/barback#158, the design system's to settle. As
// the recipe's list actions are held (DrinkDetail.tsx).
//
// An action the answer takes away goes with the focus. A suggestion row the
// list now claims hands it to the List it now in its place in its group, else
// the one before it, else the headings above; Buy next, when nothing follows
// its pick, to the rail's first heading, To buy.

/**
 * Where the focus goes when a suggestion row leaves with it, worked out after
 * the commit that took it: the row now at its place in its group, else the
 * row before that place, then the headings above it (its group's, To buy).
 */
function suggestionFocusPlan(row: HTMLElement): () => HTMLElement[] {
  const group = row.closest<HTMLElement>('.restock-section');
  const at = group ? [...group.querySelectorAll('.restock-row')].indexOf(row) : -1;
  const headings = headingTargets(row);
  return () => {
    const rows = group?.isConnected ? [...group.querySelectorAll<HTMLElement>('.restock-row')] : [];
    const actions = [rows[at], rows[at - 1]]
      .map((r) => r?.querySelector<HTMLElement>('button'))
      .filter((b): b is HTMLElement => b != null);
    return [...actions, ...headings];
  };
}

/** One row of a suggestion group (For your favorites, Restock next). */
function SuggestionRow({ children }: { children: ComponentChildren }) {
  const row = useRef<HTMLDivElement>(null);
  useFocusOnLeave(row, suggestionFocusPlan);
  return (
    <div class="restock-row" ref={row}>
      {children}
    </div>
  );
}

/** Buy next, when nothing follows its pick: the rail's first heading, then the screen. */
function buyNextFocusPlan(card: HTMLElement): () => HTMLElement[] {
  const rail = card.closest<HTMLElement>('aside');
  const doc = card.ownerDocument;
  return () => [...(rail?.querySelectorAll<HTMLElement>('h2') ?? []), ...screenTargets(doc)];
}

/** A near miss's action, when the list can no longer be read: the headings above it. */
function nearMissFocusPlan(box: HTMLElement): () => HTMLElement[] {
  const headings = headingTargets(box);
  return () => headings;
}

/**
 * A near miss's action: List it, replaced by the word Listed once the list is
 * read back. Listed is not a control, so the focus would fall to <body> with
 * the button; a press from here puts it on Listed instead, made focusable for
 * the purpose (tabIndex -1, never a Tab stop) with no ring of its own, as the
 * recipe's Listed is (DrinkDetail.tsx). Only focus that fell is moved, and
 * only after a press here.
 */
function NearMissAction({
  bottle,
  listed,
  held,
  onList,
}: {
  bottle: string;
  listed: boolean;
  held: boolean;
  onList: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  // The write is held until the list it changed is read back (onSettled in
  // useShoppingMutation waits for that read), so once the hold ends the
  // bottle is listed or it is not. Not listed (the write was refused, or the
  // read failed), nothing will replace the action: the press is let go, so a
  // listing made later from elsewhere pulls no focus here.
  useLayoutEffect(() => {
    if (!pressed.current) return;
    if (!listed) {
      if (!held) pressed.current = false;
      return;
    }
    pressed.current = false;
    const doc = box.current?.ownerDocument;
    if (doc && doc.activeElement !== null && doc.activeElement !== doc.body) return;
    box.current?.querySelector<HTMLElement>('.listed-mark')?.focus({ preventScroll: true, focusVisible: false });
  }, [listed, held]);
  // A list that can no longer be read takes the action away (listKnown): the
  // focus goes to the headings above it.
  useFocusOnLeave(box, nearMissFocusPlan);
  return (
    <div ref={box}>
      {listed ? (
        <span class="listed-mark" tabIndex={-1}>
          Listed
        </span>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          aria-disabled={held ? 'true' : undefined}
          aria-label={`List it: ${bottle}`}
          onClick={() => {
            if (held) return;
            pressed.current = true;
            onList();
          }}
        >
          List it
        </Button>
      )}
    </div>
  );
}

/** The one bottle to buy next, with its reason in the aside voice. */
function BuyNextCard({
  id,
  name,
  reason,
  held,
  onList,
}: {
  id: number;
  name: string;
  reason?: string;
  held: boolean;
  onList: () => void;
}) {
  const barId = useBarId();
  const card = useRef<HTMLElement>(null);
  useFocusOnLeave(card, buyNextFocusPlan);
  // A count whose read failed is not known, the last one in hand included
  // (unlessFailed): the card gives the ranking as its reason, as before the
  // count answers.
  const unlocks = unlessFailed(useIngredientUnlocks(barId, id));
  const line =
    reason ??
    (unlocks !== undefined && unlocks > 0
      ? `opens ${unlocks} drink${unlocks === 1 ? '' : 's'} tonight`
      : 'ranked highest for your shelf');
  return (
    <section class="buy-next" ref={card}>
      <MatchHeader label="Buy next" align="left" />
      <div class="buy-next-card">
        <div class="buy-next-main">
          <span class="buy-next-name">{name}</span>
          <span class="buy-next-reason">{line}</span>
        </div>
        {/* The card's one action is the system's brass-fill button, green-900
            on brass. The brass outline would set its 11px caps in brass on
            the card surface, 4.46:1: brass never carries small copy on a
            card, and every text pair passes AA (the design system's
            "Visual foundations"; WCAG 1.4.3). */}
        <Button variant="primary" size="sm" aria-disabled={held ? 'true' : undefined} onClick={onList}>
          List it
        </Button>
      </div>
    </section>
  );
}

/**
 * What a read answers for the question on screen, if anything. Two answers in
 * hand are not that:
 *
 * - A refetch that failed leaves the query's last answer beside the error
 *   (TanStack Query keeps `data`), and that answer is stale. No stock answer
 *   is ever served stale: the section says so in the error voice instead
 *   (ADR-007 Consequences; chrispezza/barback#61). This is unlessFailed, the
 *   rule every stock read follows.
 * - While a new family's read is under way, `data` is the previous family's
 *   answer (keepPreviousData, as a placeholder), offline the very read whose
 *   refetch failed. Under the new family's name it states something false
 *   (frontend-spec §6; chrispezza/barback#73).
 *
 * In either case the section draws no card, count or empty state from it.
 */
function answerOf<T>(read: {
  data: T | undefined;
  isError: boolean;
  isPlaceholderData: boolean;
}): T | undefined {
  return read.isPlaceholderData ? undefined : unlessFailed(read);
}

/** The shelf read as the pour section's empty states use it: its total once read. */
type ShelfRead = number | 'pending' | 'failed';

/**
 * Which empty state the pour section shows, if any. Only bare needs the
 * shelf, and is decided by it alone. The others say only what the two counts
 * support, which holds whether or not the shelf is bare, so a failed shelf
 * read does not hold them back. While the shelf is on its way they wait, so a
 * bare shelf never shows another state first.
 */
function pourEmptyState(
  shelf: ShelfRead,
  canMakeTotal: number | undefined,
  nearMissTotal: number | undefined,
  familyActive: boolean,
): 'bare' | 'near' | 'family' | 'bar' | undefined {
  if (shelf === 0) return 'bare';
  if (shelf === 'pending' || canMakeTotal !== 0 || nearMissTotal === undefined) return undefined;
  if (nearMissTotal > 0) return 'near';
  return familyActive ? 'family' : 'bar';
}

/** The most near-miss cards the section lays out; its count is of the whole trimmed set. */
const NEAR_MISS_SHOWN = 24;

/** The family empty state's line where no bottle can be named (chrispezza/barback#72). */
const FAMILY_NAMES_NONE = 'None is one bottle away either — browse them to see what they call for.';

/**
 * What the family empty state says (frontend-spec §6 Journey 2, "Family-aware
 * empty states ... come from this journey's gap data"; chrispezza/barback#74):
 * the next step its drinks give (familyNextStep), the Index's own line. It
 * waits for the family's drinks, so the state never shows one line and then
 * another. Without the shelf, or the drinks, nothing is named: a bottle a held
 * child brand covers would be (chrispezza/barback#20).
 */
function familyEmptyBody(
  shelf: ShelfIndex | 'failed',
  drinks: FamilyDrinks,
  plural: string,
): string | undefined {
  if (shelf === 'failed' || drinks === 'failed') return FAMILY_NAMES_NONE;
  if (drinks === 'pending') return undefined;
  return familyNextStep(drinks, shelf, plural) ?? FAMILY_NAMES_NONE;
}

/** One restock suggestion: live "unlocks N" (same voice as the shopping list). */
function RestockRow({
  suggestion,
  onList,
  held,
}: {
  suggestion: RecommendedIngredient;
  onList: () => void;
  held: boolean;
}) {
  const barId = useBarId();
  // No count whose read failed (unlessFailed), as a To buy row states none.
  const unlocks = unlessFailed(useIngredientUnlocks(barId, suggestion.id));
  return (
    <SuggestionRow>
      <span class="restock-name">{suggestion.name}</span>
      {unlocks !== undefined && unlocks > 0 && (
        <span class="restock-unlocks">unlocks {unlocks}</span>
      )}
      <Button size="sm" variant="ghost" aria-disabled={held ? 'true' : undefined} onClick={onList}>
        List it
      </Button>
    </SuggestionRow>
  );
}

export function Tonight() {
  const barId = useBarId();
  const family = useActiveFamily();
  // The family's tag id is known once GET /tags answers. Until then the two
  // sections' reads wait: asked for without the tag they would be the whole
  // bar's, shown while the URL and the family bar name the family (ADR-002
  // Validation: one tag-filtered query; chrispezza/barback#73). The sections
  // name the family meanwhile, with no count and no cards, as across a switch.
  const familyPending = family?.pending === true;
  const familyFilter = family?.tagId !== undefined ? { tag_id: family.tagId } : {};
  // Scoped copy: "sours you can pour" — the whole-bar line above stays whole-bar.
  const scope =
    family !== undefined && (family.tagId !== undefined || familyPending) ? family.def.plural : undefined;

  const canMake = useCocktails(barId, { on_shelf: true, ...familyFilter }, 24, !familyPending);
  // The server's one-away candidates, read whole so the section's count is of
  // the trimmed set (chrispezza/barback#19). Without a family it is the same
  // read as the status line's below, under the same key: one request.
  const nearMiss = useCocktails(
    barId,
    { missing_ingredients: 1, ...familyFilter },
    NEAR_MISS_READ,
    !familyPending,
  );
  const profileQuery = useProfile();
  const profile = profileQuery.data;
  const shoppingList = useShoppingList(barId, profile?.id);
  const checkOff = useCheckOff(barId, profile?.id);
  const { route } = useLocation();
  const [showAllPour, setShowAllPour] = useState(false);

  // A cold start with the API out of reach (ADR-007; chrispezza/barback#63):
  // /bars and /profile fail first, and every read keyed on them stays
  // disabled, so it never errors on its own. A section whose prerequisite
  // failed says so in the error voice, as one whose own read failed does.
  const bars = useBars();
  const barsFailed = barId === undefined && bars.isError;
  const profileFailed = profile?.id === undefined && profileQuery.isError;
  /**
   * Ask again for what failed: the bootstrap a section waits on, and its own
   * reads. A read two of them share (the shelf is the pour section's and the
   * offer's) is asked for once: a second refetch would cancel the first.
   */
  function retry(...own: { isError: boolean; refetch: () => Promise<unknown> }[]) {
    if (barsFailed) void bars.refetch();
    if (profileFailed) void profileQuery.refetch();
    for (const read of new Set(own)) if (read.isError) void read.refetch();
  }

  // Each section draws only on what its read answers (answerOf): after a
  // failed refetch, its error line alone, never the cards and count of the
  // last good read beside it; across a family switch, its header with no
  // count and no cards until the new family's read lands, as on a first load.
  const canMakeAnswer = answerOf(canMake);
  const canMakeTotal = canMakeAnswer?.meta?.total;
  const pourCards = canMakeAnswer?.data ?? [];

  const listItems = shoppingList.data?.data ?? [];
  // A list Tonight cannot read, whichever read failed, is shown as the stamped
  // snapshot alone: read-only, and nothing else in the rail writes (ADR-007
  // Decision and Consequences; chrispezza/barback#62). The cached rows a
  // failed refetch leaves behind are not shown beside it.
  const listUnavailable = shoppingList.isError || barsFailed || profileFailed;
  const snapshot = listUnavailable ? readListSnapshot() : null;
  // Until the list has been read, the rail states no count and no empty line:
  // an empty state is a fact, never a read still under way (frontend-spec §5;
  // chrispezza/barback#69).
  const listKnown = !listUnavailable && shoppingList.data !== undefined;
  // To buy is ranked by what each bottle unlocks (frontend-spec §6 Journey 3),
  // on the counts the rows state: the same reads, under the same keys, as each
  // ShoppingRow's. They are asked for only while the rows can show. The rows
  // wait in name order until every count has answered, then settle once; the
  // order settled last is held while any count is read, or read again, so a
  // bottle listed onto a ranked list waits below it, and a check-off's
  // refreshed counts move the rows once, when the last one answers (rankList,
  // answeredCounts). Writing the ref here is idempotent: the same reads give
  // the same order.
  const unlockCounts = useUnlockCounts(
    barId,
    listUnavailable ? [] : listItems.map((item) => item.ingredient.id),
  );
  const settledOrder = useRef<readonly number[]>([]);
  const toBuy = rankList(listItems, unlockCounts, settledOrder.current);
  if (toBuy.settled) settledOrder.current = toBuy.rows.map((item) => item.ingredient.id);

  // Dashboard lead: whole-bar counts, deliberately unscoped by family — the
  // line is the bar's status; the scoped story is told by the sections below.
  const barCanMake = useCocktails(barId, { on_shelf: true }, 1);
  const barNearMiss = useCocktails(barId, { missing_ingredients: 1 }, NEAR_MISS_READ);
  const statusReady =
    barCanMake.data?.meta !== undefined &&
    barNearMiss.data?.meta !== undefined &&
    shoppingList.data !== undefined;
  // Once a read the line waits on has failed (the bootstrap included, through
  // listUnavailable), the line says nothing: not "Counting the bar…" for good,
  // and not the counts a failed refetch left in hand (ADR-007;
  // chrispezza/barback#61). It speaks again once its reads answer.
  const statusFailed = listUnavailable || barCanMake.isError || barNearMiss.isError;
  // The line has no error line of its own, nor has the rail's standing, which
  // shares the whole-bar can-pour read (src/app.tsx, RailNav). The two
  // sections' Retry ask for the line's reads again too, so both speak again
  // once the bar answers, on this screen (chrispezza/barback#103).
  const statusReads = [barCanMake, barNearMiss, shoppingList];

  // Restock (frontend-spec §2, §9; ADR-008): ranked by the server against the
  // user's shelf, the one Barback writes, so it already leaves out what that
  // shelf holds (chrispezza/barback#22). The client filter in data/buy-next.ts
  // stays as a safety net for what the ranking cannot see: the list, staples,
  // favourites and held child brands (ADR-001: never an upstream patch).
  const recommendations = useRecommendations(barId, profile?.id);
  const shelf = useShelf(barId);
  // GET /cocktails carries no variant flags: the cards and the favourites gaps
  // read a held child brand off the shelf (chrispezza/barback#20). Only off a
  // shelf that answered: a refetch that failed leaves the last answer in hand
  // (unlessFailed), and a brand taken off the shelf since would still be painted
  // as held on fresh cards. Without it the cards read their own line flags,
  // which see no child brand, under the pour section's error line
  // (chrispezza/barback#104).
  const shelfAnswer = unlessFailed(shelf);
  const shelfIdx = shelfAnswer ? shelfIndex(shelfAnswer.data) : undefined;
  // Buy next and both groups are decided against what is owned or listed.
  // Before the shelf and the list have both been read, that set is empty and
  // no held child brand is known, so they would offer a bottle already on the
  // shelf or the list, with a live "List it" (chrispezza/barback#69). They
  // wait for both reads, and for reads of their own (below). A shelf read that
  // failed, with an older answer in hand or none, says so where they go
  // instead (ADR-007 Consequences).
  const suggestionsReady = listKnown && shelfAnswer !== undefined;

  // One bottle away is the server's candidates trimmed to the cards that name
  // exactly one missing bottle (trimNearMiss; chrispezza/barback#19): a drink
  // the server also pours is not in the section, and every count states what
  // is left. The trim reads the shelf once it has answered, and the line flags
  // and the server's in_shelf until then, which already drop what it pours.
  // While the family's tag is on its way the section's read is held, and its
  // key is then the status line's whole-bar read, whose answer the cache would
  // hand it: the section shows none of it under the family's name (ADR-002;
  // chrispezza/barback#73).
  const nearMissAnswer = familyPending ? undefined : answerOf(nearMiss);
  const nearMissSet = nearMissAnswer ? trimNearMiss(nearMissAnswer.data, shelfIdx) : undefined;
  const nearMissTotal = nearMissSet?.length;
  const nearMissCards = nearMissSet?.slice(0, NEAR_MISS_SHOWN) ?? [];
  const barNearMissTotal =
    barNearMiss.data !== undefined ? trimNearMiss(barNearMiss.data.data, shelfIdx).length : undefined;

  // What the pour section says when nothing pours (frontend-spec §5 "Empty
  // states are directive", §6 family-aware empty states). A bare shelf is a
  // fact about the shelf, never about the counts under a family: the family
  // only refines Tonight's stock axis (§6), so a stocked shelf with nothing in
  // the family within reach is pointed at the family, not told to stock up.
  // A shelf read that failed says nothing about bareness, even with an older
  // answer in hand; the section says the read failed instead.
  // The counts are answerOf's: neither the previous family's (placeholderData,
  // while the new family's read is under way) nor one whose refetch failed
  // says anything about this family.
  const pourEmpty = pourEmptyState(
    shelf.isError
      ? 'failed'
      : shelfAnswer
        ? (shelfAnswer.meta?.total ?? shelfAnswer.data.length)
        : 'pending',
    canMakeTotal,
    nearMissTotal,
    scope !== undefined,
  );
  // The family's own drinks are read only once its counts say nothing in it
  // pours or is one bottle away, and only against a shelf that answered.
  const familyDrinks = useFamilyDrinks(
    barId,
    family?.tagId,
    pourEmpty === 'family' && shelfIdx !== undefined,
  );
  const familyBody =
    pourEmpty === 'family' && scope !== undefined
      ? familyEmptyBody(shelfIdx ?? 'failed', familyDrinks, scope)
      : undefined;
  // A family read to hold no drinks has nothing to browse: the Index under it
  // says only that (data/match.ts familyHoldsNoDrinks), so its empty state
  // offers the one action that helps, the way to the other families (the
  // design system's "Content fundamentals": empty states name the next
  // action). Until its drinks are read, or when they could not be, Browse
  // stays: the family may hold some.
  const familyBrowsable = typeof familyDrinks === 'string' || familyDrinks.length > 0;
  const shoppingMutation = useShoppingMutation(barId, profile?.id);
  // What is owned or listed, as far as the reads answer: a shelf read that
  // failed adds nothing (chrispezza/barback#104).
  const ownedOrListed = new Set([
    ...listItems.map((item) => item.ingredient.id),
    ...(shelfAnswer?.data.map((i) => i.id) ?? []),
  ]);
  // Free-form add: same type-ahead the Shelf uses, writing to the list.
  const [listQuery, setListQuery] = useState('');
  const listResults = useIngredientSearch(useDebounced(listQuery, 200));
  // A search with no answer, failed or paused offline, says so in the chip row
  // and shows no chip, as the Shelf's picker and the Index's search do
  // (ADR-007 Consequences; chrispezza/barback#107).
  const listSearchUnanswered = listResults.isError || listResults.isPaused;
  const listHits = listSearchUnanswered ? undefined : listResults.data;
  const listedIds = new Set(listItems.map((item) => item.ingredient.id));

  // Listing a bottle from a suggestion moves it out of that group and into the
  // list — off-screen on a phone — so every "List it" leaves a receipt.
  function listIt(id: number, name: string) {
    // Held while a list write is out: the press is turned away here (#159).
    if (shoppingMutation.isPending) return;
    shoppingMutation.mutate(
      { ingredientIds: [id], action: 'add' },
      { onSuccess: () => showToast({ message: `${name} — listed.` }) },
    );
  }

  // Par-level staples: the curated file IS the standing order, so a staple
  // that leaves the shelf is queued automatically — with attribution (toast +
  // 'Staple' detail on the row). Once per emptying: data/buy-next.ts holds a
  // queued staple for the page session, so leaving Tonight does not forget it,
  // until this screen reads it back on the shelf. Opt out by editing
  // data/staples.ts.
  const staples = useStaples(barId, STAPLE_SLUGS);
  const stapleIds = new Set((staples.data ?? []).map((s) => s.id));
  // Which staples are out is decided only from a staples read that has just
  // answered, as the list is (listRead, below): the standing orders are writes
  // the user did not tap (ADR-008). Not the last answer while the staples are
  // read again, nor the one a failed refetch leaves in hand: either may say a
  // staple is out that is back on the shelf, or on it when it has run out.
  const freshStaples = staples.isSuccess && !staples.isFetching ? staples.data : undefined;
  // What this mount has sent. A failed write leaves the session memory so the
  // next mount sends it again; this mount does not, or a lasting failure would
  // loop (mutations do not retry).
  const sentThisMount = useRef(new Set<number>());
  const staplesOut = staplesToQueue(
    freshStaples ?? [],
    listedIds,
    new Set([...queuedThisSession, ...sentThisMount.current]),
  );
  // On every staples read, one that answers unchanged included. TanStack then
  // keeps the same data, so keyed on the data alone this would not run, and a
  // staple dropped on the shelf while that read was under way (dropFromList)
  // would stay held: its next emptying would not be queued.
  useEffect(() => {
    if (staples.data === undefined) return;
    forgetRestocked(staples.data);
    for (const s of staples.data) if (s.in_shelf) sentThisMount.current.delete(s.id);
  }, [staples.data, staples.dataUpdatedAt]);
  // Queue only against a list just read (ADR-008 with ADR-007). Not while the
  // list cannot be read: the rail shows the snapshot alone. Nor while a read
  // is under way: the rows in hand may be the stale ones a failing refetch
  // leaves behind, and that failure is known only once its retry fails.
  const listRead = shoppingList.isSuccess && !shoppingList.isFetching && !listUnavailable;
  // A staple already on that list while off the shelf has had its standing
  // order met, as a rule by an earlier session, so it is held as queued too:
  // dropped later this session, it stays dropped (chrispezza/barback#55).
  const listedKey = [...listedIds].join(',');
  useEffect(() => {
    if (freshStaples === undefined || !listRead) return;
    rememberListed(freshStaples, listedIds);
  }, [freshStaples, listRead, listedKey]);
  useEffect(() => {
    if (profile?.id === undefined || staplesOut.length === 0) return;
    if (!listRead) return; // don't queue against a stale view
    const ids = staplesOut.map((s) => s.id);
    const queuedNames = staplesOut.map((s) => s.name).join(', ');
    rememberQueued(ids);
    for (const id of ids) sentThisMount.current.add(id);
    shoppingMutation
      .mutateAsync(
        { ingredientIds: ids, action: 'add' },
        { onSuccess: () => showToast({ message: `Staples out — queued: ${queuedNames}.` }) },
      )
      // The promise settles after Tonight unmounts too; mutate's onError would not.
      .catch(() => forgetQueued(ids));
  }, [staplesOut.map((s) => s.id).join(','), profile?.id, listRead]);

  // A bottle taken off the list by hand. A staple stays dropped, as above;
  // dropped before the staples read lands, while it is being read again, or
  // after a refetch of it failed, the staples in hand may be stale and the list
  // read after the drop no longer carries it, so it is held as the drop is
  // sent (rememberDropped).
  function dropFromList(id: number) {
    rememberDropped(id, freshStaples);
    shoppingMutation.mutate({ ingredientIds: [id], action: 'remove' });
  }

  // What the favorited drinks still need — aspiration outranks the generic
  // server ranking, so these pin above Restock next (data/buy-next.ts).
  const favorites = useCocktails(barId, { favorites: true }, 100);
  // Beyond the shelf and the list (suggestionsReady), each part of the offer
  // is decided from reads of its own, and waits for every one of them: the
  // offer is one ranking whose groups leave out what a higher one claimed
  // (ADR-008), so a part shown early would show one bottle and then another.
  // A read that failed decides nothing, the answer a failed refetch leaves in
  // hand included (unlessFailed); the rail says so instead.
  const favoritesAnswer = unlessFailed(favorites);
  const recommendationsAnswer = unlessFailed(recommendations);
  const staplesAnswer = unlessFailed(staples);
  const favoriteNeeds = rankFavoriteNeeds(
    favoriteGaps(
      favoritesAnswer?.data ?? [],
      ownedOrListed,
      shelfIdx,
      // Off-shelf staples are on their way by standing order (#151).
      new Set((staplesAnswer ?? []).filter((s) => !s.in_shelf).map((s) => s.id)),
    ),
  );
  // Staples and favorite gaps own their groups; both stay out of the
  // general suggestions, as does a parent a held brand already covers.
  const suggestions = restockSuggestions(
    recommendationsAnswer ?? [],
    ownedOrListed,
    stapleIds,
    favoriteNeeds,
    shelfIdx,
  );
  // Buy next: one decision-ready bottle, which leaves the group it came from.
  const {
    pick: buyNext,
    favoriteNeeds: favoriteNeedsShown,
    suggestions: suggestionsShown,
  } = buyNextGroups(favoriteNeeds, suggestions);
  // For your favorites is decided from the favourites. Restock next, and the
  // empty state's names (its first three), leave out the staples and what the
  // favourites claim, so they wait for those reads as well as the ranking.
  const favoritesReady = suggestionsReady && favoritesAnswer !== undefined;
  const restockReady =
    favoritesReady && recommendationsAnswer !== undefined && staplesAnswer !== undefined;
  // Buy next is the favourites' leader whenever they need a bottle, which no
  // ranking outranks; only when they need none is it Restock next's.
  const buyNextReady = favoriteNeeds.length > 0 ? favoritesReady : restockReady;
  // The reads the offer is decided from, beyond the list: one error line for
  // whichever failed, not one per read (chrispezza/barback#71). A staples
  // read that failed, first or again, also leaves the standing orders unrun
  // until it answers (freshStaples). The two sections' Retry ask for them
  // again too, as for the status line's reads: after an outage that failed
  // them all, the rail offers again with the section rather than raising a
  // line of its own once the list is back.
  const offerReads = [shelf, favorites, recommendations, staples];
  const offerFailed = offerReads.some((read) => read.isError);

  // One failure is announced once (WCAG 4.1.3; chrispezza/barback#71). A read
  // several sections wait on stops each of them, and each says so, but only
  // the first in the page's order carries the alert; the others say the same
  // words without one. The pour section is first, and its line stands for
  // /bars (as do the near section's and the rail's) and for the shelf (as
  // does the offer's), so it announces both; /profile, which only the rail
  // waits on, is the rail's to announce. A section's own read is its own.
  // Each Retry is named for what it asks again, so the screen's several are
  // told apart; each still asks for everything its line stands for (retry).
  const nearAnnounces = nearMiss.isError;
  const listAnnounces = !barsFailed;
  const offerAnnounces = favorites.isError || recommendations.isError || staples.isError;
  const drinks = scope ?? 'drinks';

  return (
    <main class="screen">
      <h1>Tonight</h1>
      {/* The three numbers are also the way to their sections — on one column
          the list can sit a long way down. Plain hash links: preact-iso leaves
          them to the browser, which also moves focus to the target. */}
      {!statusFailed && (
        <p class="bar-status" aria-busy={!statusReady}>
          {statusReady ? (
            <>
              You can pour{' '}
              <a href="#pour"><strong>{barCanMake.data?.meta?.total}</strong></a> ·{' '}
              <a href="#near"><strong>{barNearMissTotal}</strong></a> one bottle away ·{' '}
              <a href="#buy"><strong>{listItems.length}</strong></a> to buy
            </>
          ) : (
            <span class="recipe-aside">Counting the bar…</span>
          )}
        </p>
      )}
      <FamilyPicker />

      {/* Grid areas put the list ABOVE the near-miss stack on one column —
          the actionable gap must never hide under 38 drink cards. */}
      <div class="tonight-grid">
        <section class="tonight-pour" id="pour" tabIndex={-1}>
          <MatchHeader label={scope ? `${scope} you can pour` : 'You can pour'} count={canMakeTotal} />
          {/* The shelf is this section's too: it decides a bare shelf, and the
              cards read held child brands off it. One line for whatever failed. */}
          {(canMake.isError || shelf.isError || barsFailed) && (
            <ErrorLine
              retries={`the ${drinks} you can pour`}
              onRetry={() => retry(canMake, shelf, ...statusReads, ...offerReads)}
            />
          )}
          {pourEmpty === 'near' && (
            <EmptyState body="Nothing pours yet — the bottles below are one purchase away." />
          )}
          <ul class={showAllPour ? 'card-list' : 'card-list card-list--capped'}>
            {pourCards.map((c) => (
              <li key={c.id}>
                <DrinkCard
                  name={c.name}
                  favorited={c.is_favorited}
                  href={`/drinks/${c.slug}`}
                  ingredients={cardIngredients(c, shelfIdx)}
                  match="full"
                />
              </li>
            ))}
          </ul>
          {!showAllPour && pourCards.length > POUR_PREVIEW && (
            <p class="show-all-row">
              <Button variant="ghost" size="sm" onClick={() => setShowAllPour(true)}>
                Show all {canMakeTotal ?? pourCards.length}
              </Button>
            </p>
          )}
          {/* familyBody is decided only for the family state, once it can be said. */}
          {familyBody !== undefined && family !== undefined && scope !== undefined && (
            <EmptyState
              title={`No ${scope} pour yet`}
              body={familyBody}
              action={
                <>
                  {familyBrowsable && (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => route(`/drinks?family=${family.def.tag.replace('family:', '')}`)}
                      >
                        {`Browse ${scope}`}
                      </Button>{' '}
                    </>
                  )}
                  {/* The state's lead action wears the outline; beside Browse it is the quiet one. */}
                  <Button
                    variant={familyBrowsable ? 'ghost' : 'secondary'}
                    size="sm"
                    onClick={() => {
                      // The query changes and this state goes with the
                      // button: the focus goes to ALL first (#185).
                      focusAllFamilies();
                      route('/tonight');
                    }}
                  >
                    Show all families
                  </Button>
                </>
              }
            />
          )}
          {(pourEmpty === 'bare' || pourEmpty === 'bar') && (
            <EmptyState
              title={pourEmpty === 'bare' ? 'The shelf is bare' : 'Nothing pours yet'}
              body={
                // The names are Restock next's suggestions, decided against
                // what is owned or listed, the staples and what the favourites
                // claim: like Restock next, they wait for every one of those
                // reads (restockReady), and one that failed names none
                // (chrispezza/barback#104). The counts still speak.
                // The line says what that ranking counts: the recipes that
                // call a bottle at all (potential_cocktails,
                // IngredientService::getIngredientsForPossibleCocktails at
                // v5.15.3), not the drinks it would open. On a bare shelf a
                // gin alone opens none. It says how the names were ranked,
                // never that they lead it: the staples and the favourites'
                // bottles set aside before them may be called for by more
                // recipes, and the third may tie the next.
                restockReady && suggestions.length > 0
                  ? `Start with ${suggestions
                      .slice(0, 3)
                      .map((s) => s.name)
                      .join(', ')} — ranked by how many recipes call for them.`
                  : pourEmpty === 'bare'
                    ? 'Add a spirit, a citrus and a sweetener and the first drinks open up.'
                    : // A stocked shelf may hold all three already: say only what the counts do.
                      'Nothing is one bottle away either — add to the shelf and the first drinks open up.'
              }
              action={
                <>
                  <Button variant="secondary" size="sm" onClick={() => route('/shelf')}>
                    Stock the shelf
                  </Button>{' '}
                  <Button variant="ghost" size="sm" onClick={() => route('/first-pours')}>
                    Start with the classics
                  </Button>
                </>
              }
            />
          )}
        </section>

        <section class="tonight-near" id="near" tabIndex={-1}>
          <MatchHeader
            label={scope ? `${scope} one bottle away` : 'One bottle away'}
            count={nearMissTotal}
            tone="gap"
          />
          {(nearMiss.isError || barsFailed) && (
            <ErrorLine
              announce={nearAnnounces}
              retries={`the ${drinks} one bottle away`}
              onRetry={() => retry(nearMiss, ...statusReads, ...offerReads)}
            />
          )}
          {/* A near miss converts directly to the list (frontend-spec §6
              Journey 1): beside each card, outside its link, as the classics
              compose a card and its action, a tap lists the one bottle the
              card names (ADR-008: a suggestion is listed on a tap, never by
              itself). A card that names none (the #19 overlap) offers nothing.
              Listed or not is a fact about the list, so neither shows before
              the list has been read, nor while it cannot be (ADR-007). */}
          <ul class="card-list">
            {nearMissCards.map((c) => {
              const bottle = oneBottleAway(c, shelfIdx);
              return (
                <li key={c.id} class="first-pour-item">
                  <DrinkCard
                    name={c.name}
                    favorited={c.is_favorited}
                    href={`/drinks/${c.slug}`}
                    ingredients={cardIngredients(c, shelfIdx)}
                    match="near"
                  />
                  {/* Its own block, so the action keeps its width and sits at
                      the left under the card's missing-line: nothing is
                      centred but empty states and the ratio device. It says
                      what every list action on Tonight says, in words (the
                      design system's "Iconography": affordances are words,
                      not marks), and its name starts with them before naming
                      the bottle, so the label is in the name (WCAG 2.5.3). */}
                  {listKnown && bottle !== undefined && (
                    <NearMissAction
                      bottle={bottle.name}
                      listed={listedIds.has(bottle.id)}
                      held={shoppingMutation.isPending}
                      onList={() => listIt(bottle.id, bottle.name)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        <aside class="tonight-rail" id="buy" tabIndex={-1}>
          {buyNextReady && buyNext && (
            <BuyNextCard
              id={buyNext.id}
              name={buyNext.name}
              reason={buyNext.reason}
              held={shoppingMutation.isPending}
              onList={() => listIt(buyNext.id, buyNext.name)}
            />
          )}
          <MatchHeader
            label="To buy"
            count={listKnown ? listItems.length : undefined}
            tone="gap"
          />
          {listUnavailable ? (
            snapshot ? (
              <div>
                {/* A status line about the data, mostly numerals: the
                    interface face, never italic Caslon, which marks
                    ingredient names and editorial asides and never numbers
                    (the design system's "Content fundamentals"). The names
                    under it are ingredients and keep it
                    (chrispezza/barback#66). */}
                <p class="offline-status">
                  Offline — the list as it stood{' '}
                  {snapshotStamp(new Date(snapshot.at), new Date())}.
                </p>
                <ul class="snapshot-list">
                  {snapshot.names.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <ErrorLine
                announce={listAnnounces}
                retries="the list"
                onRetry={() => retry(shoppingList)}
              />
            )
          ) : (
            <>
              <SearchField
                value={listQuery}
                label="Add to the list"
                placeholder="Search ingredients"
                onChange={setListQuery}
                onClear={() => setListQuery('')}
              />
              {/* Listed or not is a fact about the list, so no chip shows
                  before the list has been read: one already listed would show
                  as not, and a tap would list it again rather than take it off. */}
              {listKnown && listQuery.trim().length >= 1 && (
                <div class="chip-row">
                  {listSearchUnanswered && (
                    <ErrorLine retries="the search" onRetry={() => retry(listResults)} />
                  )}
                  {listHits?.map((hit) => {
                    const isListed = listedIds.has(hit.id);
                    return (
                      <IngredientChip
                        key={hit.id}
                        label={hit.name}
                        state={isListed ? 'have' : 'default'}
                        aria-disabled={shoppingMutation.isPending ? 'true' : undefined}
                        onToggle={() => {
                          // Held while a list write is out (#159).
                          if (shoppingMutation.isPending) return;
                          if (isListed) dropFromList(hit.id);
                          else shoppingMutation.mutate({ ingredientIds: [hit.id], action: 'add' });
                        }}
                      />
                    );
                  })}
                  {listHits?.length === 0 && (
                    <p class="recipe-aside">Nothing by that name.</p>
                  )}
                </div>
              )}
              {listItems.length === 0 ? (
                listKnown && (
                  <p class="recipe-aside">
                    Nothing to buy yet — a near miss puts its bottle here.
                  </p>
                )
              ) : (
                <div>
                  {toBuy.rows.map((item) => (
                    <ShoppingRow
                      key={item.ingredient.id}
                      ingredientId={item.ingredient.id}
                      name={item.ingredient.name}
                      isStaple={stapleIds.has(item.ingredient.id)}
                      onCheckOff={() => checkOff(item.ingredient.id)}
                      onDrop={() => {
                        if (!shoppingMutation.isPending) dropFromList(item.ingredient.id);
                      }}
                    />
                  ))}
                  <p class="print-row">
                    <Button variant="ghost" size="sm" onClick={() => window.print()}>
                      Print the list
                    </Button>
                  </p>
                </div>
              )}

              {/* The reads the offer is decided from, the shelf's included: one
                  line for whichever failed, here, where the offer would go,
                  and nothing offered that it decides. */}
              {offerFailed && (
                <ErrorLine
                  announce={offerAnnounces}
                  retries="the suggestions"
                  onRetry={() => retry(...offerReads)}
                />
              )}

              {favoritesReady && favoriteNeedsShown.length > 0 && (
                <section class="restock-section">
                  <MatchHeader label="For your favorites" align="left" tone="gap" />
                  {favoriteNeedsShown.map((f) => (
                    <SuggestionRow key={f.id}>
                      <span class="restock-name">{f.name}</span>
                      <span class="restock-unlocks">
                        in {f.count} favorite{f.count === 1 ? '' : 's'}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-disabled={shoppingMutation.isPending ? 'true' : undefined}
                        onClick={() => listIt(f.id, f.name)}
                      >
                        List it
                      </Button>
                    </SuggestionRow>
                  ))}
                </section>
              )}

              {restockReady && suggestionsShown.length > 0 && (
                <section class="restock-section">
                  <MatchHeader label="Restock next" align="left" />
                  {suggestionsShown.map((s) => (
                    <RestockRow
                      key={s.id}
                      suggestion={s}
                      held={shoppingMutation.isPending}
                      onList={() => listIt(s.id, s.name)}
                    />
                  ))}
                </section>
              )}
            </>
          )}
        </aside>
      </div>
    </main>
  );
}
