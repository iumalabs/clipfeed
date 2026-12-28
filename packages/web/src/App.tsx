import { useEffect, useMemo, useReducer, useRef, useState } from "preact/hooks";
import type {
  AddedVia,
  ArticleCounts,
  ArticleFacets,
  ArticleListItem,
} from "@clipfeed/shared/types";
import { dictionaries, type Lang, readStoredLang, writeStoredLang } from "./i18n/i18n.ts";
import { useTheme } from "./lib/ui/theme.ts";
import {
  type ArticleCountsParams,
  type ArticlesQueryParams,
  createArticle,
  deleteArticle,
  getAdminArticle,
  getAdminArticleCounts,
  getAdminArticleFacets,
  getAdminMe,
  getArticle,
  getArticleCounts,
  getArticleFacets,
  listAdminArticles,
  listArticles,
  patchArticle,
  resummarizeArticle,
  retryArticle,
  searchAdminArticles,
  searchArticles,
} from "./lib/api/api.ts";
import { computeDayBoundaries } from "./lib/feed/dayBoundaries.ts";
import { computeSourceFacets, computeTagFacets } from "./lib/feed/facets.ts";
import {
  readStoredSearchMode,
  type SearchMode,
  writeStoredSearchMode,
} from "./lib/search/searchMode.ts";
import {
  isShowingSemanticFallback,
  shouldRunSemanticFallback,
} from "./lib/search/searchFallback.ts";
import { computeLogoResetState } from "./lib/feed/feedReset.ts";
import { canMutate, classifyMeOutcome, resolveEffectiveLang } from "./lib/api/ownerMode.ts";
import { findPickOfTheDay } from "./lib/feed/pickOfTheDay.ts";
import { countActiveFilters, EMPTY_FILTER_STATE, filterReducer } from "./lib/feed/filterState.ts";
import {
  bucketSection,
  type DateSection,
  groupArticlesBySection,
} from "./lib/feed/dateGrouping.ts";
import {
  readStoredSectionState,
  type SectionOpenState,
  writeStoredSectionState,
} from "./lib/feed/sectionState.ts";
import { fetchInitialPages, shouldFetchOnEarlierExpand } from "./lib/feed/pagination.ts";
import { loadAgentSchedule } from "./lib/api/agentSchedule.ts";
import { loadRepoUrl } from "./lib/api/repoConfig.ts";
import { loadTelegramChannelUrl } from "./lib/api/telegramConfig.ts";
import { classifyApiError, localizedErrorMessage } from "./lib/api/errorMessages.ts";
import { mergeRefreshedArticles, pickFailedIds } from "./lib/feed/failedRefresh.ts";
import { isArticleInList, isUnknownPath, parseDeepLinkId } from "./lib/feed/deepLink.ts";
import {
  classifyDuplicateState,
  duplicateRevealMessage,
  extractDuplicateInfo,
} from "./lib/feed/duplicateReveal.ts";
import { applyFeedPollSnapshot, feedPollDelayMs, hasPendingArticles } from "./lib/feed/feedPoll.ts";
import { translateQueue } from "./lib/content/translateQueue.ts";
import { Header } from "./components/Header.tsx";
import { AddModal } from "./components/AddModal.tsx";
import { ActiveFilterChips, Sidebar } from "./components/Sidebar.tsx";
import { FilterSheet } from "./components/FilterSheet.tsx";
import { Feed } from "./components/Feed.tsx";
import { Toast } from "./components/Toast.tsx";
import { Footer } from "./components/Footer.tsx";
import { ScrollToTopButton } from "./components/ScrollToTopButton.tsx";
import { DeepLinkedArticle } from "./components/DeepLinkedArticle.tsx";
import { NotFound } from "./components/NotFound.tsx";

// The header's "Hacker News" button. Not to be confused with
// news.ycombinator.com, whose articles have the `hn` tag.
const HACKER_NEWS_SOURCE = "thehackernews.com";

const SEARCH_DEBOUNCE_MS = 300;
const PAGE_LIMIT = 20;
// Safety valve for the initial "keep fetching until Today+Yesterday are
// covered" loop (see the effect below) — real daily volume is nowhere near
// this many pages (DAILY_SUMMARY_LIMIT keeps it to a few pages a day), so this
// only guards against a pathological/misconfigured dataset ever turning
// into an unbounded fetch loop.
const MAX_INITIAL_PAGES = 25;

// Owner mode fetches the full row (real `error`/`faithfulness_json`/
// `faithfulness_verdict` included) from /api/admin/articles; visitor mode
// fetches the redacted public shape from /api/articles and fills in
// `error: null`, `faithfulness_json: null`, and `faithfulness_verdict: null`
// since none is genuinely available — ArticleCard never renders any of them
// directly in visitor mode (error uses fail_class instead, which both shapes
// carry; faithfulness_verdict/faithfulness_json are owner-mode-only, gated by
// isOwner before ArticleCard ever reads them — see
// visibleFaithfulnessBadgeInfo), so these nulls are inert, not a
// re-introduction of the stale-empty-error bug this same field once had.
async function fetchArticleList(
  isOwner: boolean,
  params: ArticlesQueryParams,
): Promise<{ items: ArticleListItem[]; next_cursor: string | null }> {
  if (isOwner) return await listAdminArticles(params);
  const res = await listArticles(params);
  return {
    items: res.items.map((item) => ({
      ...item,
      error: null,
      faithfulness_verdict: null,
      faithfulness_json: null,
      faithfulness_enforced_at: null,
      summary_model: null,
    })),
    next_cursor: res.next_cursor,
  };
}

// Task 51: COUNT-only companion to fetchArticleList above — same
// owner/visitor endpoint split (owner sees every status, a visitor only
// 'ready'), same filters. Boundaries are recomputed on every call (cheap,
// pure) rather than memoized, so a call that happens to straddle local
// midnight always uses a fresh "today".
function fetchArticleCounts(
  isOwner: boolean,
  params: ArticleCountsParams,
): Promise<ArticleCounts> {
  const boundaries = computeDayBoundaries();
  return isOwner ? getAdminArticleCounts(boundaries, params) : getArticleCounts(boundaries, params);
}

// True per-tag/per-source counts across every matching row — same
// owner/visitor split as fetchArticleCounts above (a visitor only ever sees
// status='ready'). Replaces the old client-side computeTagFacets/
// computeSourceFacets (still kept in lib/feed/facets.ts, but only as the
// semantic-search-mode fallback — see the facets fetch effect below).
function fetchArticleFacets(
  isOwner: boolean,
  params: ArticleCountsParams,
): Promise<ArticleFacets> {
  return isOwner ? getAdminArticleFacets(params) : getArticleFacets(params);
}

// Semantic search's counterpart to fetchArticleList above — same
// owner/visitor redaction split, but no pagination (GET /api/search is a
// single bounded top-K list, already ranked by similarity — see search.ts
// on the API side) and no tag/source/archived filters, since the endpoint
// doesn't take any. Scores are dropped here on purpose: this repo's own SPA
// deliberately never shows them (see docs/semantic-search.md "Semantic dedup & search") —
// ordering alone carries the ranking.
async function fetchSemanticSearch(isOwner: boolean, query: string): Promise<ArticleListItem[]> {
  if (isOwner) {
    const res = await searchAdminArticles(query, PAGE_LIMIT);
    return res.items.map((item) => item.article);
  }
  const res = await searchArticles(query, PAGE_LIMIT);
  return res.items.map((item) => ({
    ...item.article,
    error: null,
    faithfulness_verdict: null,
    faithfulness_json: null,
    faithfulness_enforced_at: null,
    summary_model: null,
  }));
}

// Same owner/visitor redaction split as fetchArticleList above, but for a
// single row by id — used by the deep-link resolution effect below when a
// Telegram-post link (#article-<id>, see lib/feed/deepLink.ts) points at an
// article that isn't in the currently loaded page(s).
async function fetchArticleById(isOwner: boolean, id: string): Promise<ArticleListItem> {
  if (isOwner) return await getAdminArticle(id);
  const article = await getArticle(id);
  return {
    ...article,
    error: null,
    faithfulness_verdict: null,
    faithfulness_json: null,
    faithfulness_enforced_at: null,
    summary_model: null,
  };
}

export function App() {
  const [lang, setLangState] = useState<Lang>(() => readStoredLang(localStorage));
  const [theme, toggleTheme] = useTheme();

  const [searchInput, setSearchInput] = useState("");
  const [searchMode, setSearchModeState] = useState<SearchMode>(() =>
    readStoredSearchMode(localStorage)
  );
  const [filters, dispatchFilter] = useReducer(filterReducer, EMPTY_FILTER_STATE);
  const { tag: activeTag, source: activeSource, query } = filters;
  const [archivedView, setArchivedView] = useState(false);

  const setSearchMode = (next: SearchMode) => {
    setSearchModeState(next);
    writeStoredSearchMode(localStorage, next);
  };

  // Task 43 Part 3: the query a currently-shown semantic result set came
  // from via the automatic keyword->semantic fallback (null when not in a
  // fallback state — e.g. the user picked semantic mode themselves). Drives
  // Feed.tsx's "no keyword matches — here's what's similar by meaning"
  // heading via isShowingSemanticFallback. fallbackAttemptedForRef tracks
  // which query the fallback has already been tried for, so it only ever
  // fires once per query (see shouldRunSemanticFallback); skipNextSemanticFetchRef
  // tells the main data-fetch effect below to skip its own semantic fetch
  // the one time the fallback itself just flipped searchMode — the results
  // are already in `articles`, a second fetch would be redundant.
  const [fallbackQuery, setFallbackQuery] = useState<string | null>(null);
  const fallbackAttemptedForRef = useRef<string | null>(null);
  const skipNextSemanticFetchRef = useRef(false);

  const [articles, setArticles] = useState<ArticleListItem[]>([]);
  // Task 51: the server-computed today/yesterday/earlier/total, honoring
  // the same active filters as `articles` — null means "not available yet,
  // or the endpoint failed", in which case Feed/Sidebar fall back to
  // computing from `articles` itself (the old, loaded-length-only
  // behavior). Never blocks rendering: the fetch below is fire-and-forget.
  const [articleCounts, setArticleCounts] = useState<ArticleCounts | null>(null);
  // True all-time per-tag/per-source counts, honoring the same active
  // filters as `articles` (minus the facet's own dimension — see
  // getArticleFacets on the API side). null means "not available yet, or
  // the endpoint failed, or we're in semantic-search mode" — the
  // tagFacets/sourceFacets useMemo below falls back to computing over
  // `articles` itself in that case (see lib/feed/facets.ts).
  const [articleFacets, setArticleFacets] = useState<ArticleFacets | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // Identifies the current feed load. Every filter or mode change starts a new
  // one, so a "show more" or poll response that began under an earlier load
  // can be recognized and dropped instead of landing in the wrong list.
  const feedLoadRef = useRef(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  // Task 54: mobile-only bottom sheet replacing the stacked sidebar; the
  // sheet reuses the same filter state/reducer as desktop's Sidebar — only
  // the presentation differs by breakpoint (see FilterSheet.tsx).
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [ownerModeState, setOwnerModeState] = useState<"loading" | "owner" | "visitor">(
    "loading",
  );
  const isOwner = canMutate(ownerModeState);
  const effectiveLang = resolveEffectiveLang(lang, isOwner);
  const dict = dictionaries[effectiveLang];

  // Task 37 §6 point 4: switching back to RU (or losing owner mode, which
  // forces the same effective language — see resolveEffectiveLang) drops
  // every not-yet-started translate request. Already in-flight ones are
  // left alone; their results are still stored/reused if they land after
  // the switch (see ArticleCard's onArticleUpdate).
  useEffect(() => {
    if (effectiveLang !== "en") translateQueue.cancelQueued();
  }, [effectiveLang]);
  const [sectionOpen, setSectionOpen] = useState<SectionOpenState>(() =>
    readStoredSectionState(localStorage)
  );
  const [agentHourUtc, setAgentHourUtc] = useState<number | null>(null);
  const [agentHourUtc2, setAgentHourUtc2] = useState<number | null>(null);
  // Task 30 Part D: null hides both the header's GitHub icon and the
  // footer's license link (see repoConfig.ts, Header.tsx, Footer.tsx).
  const [repoUrl, setRepoUrl] = useState<string | null>(null);
  // Task 56: null hides the "Subscribe on Telegram" banner in both the
  // desktop Sidebar and the mobile FilterSheet (see telegramConfig.ts).
  const [telegramChannelUrl, setTelegramChannelUrl] = useState<string | null>(null);

  // Deep-link resolution (Task 29 Part B, extended in Task 32 Part B: a
  // Telegram drip post links to "/a/<id>" now — a real path, required for
  // link previews — but the legacy "#article-<id>" hash from
  // already-published posts is still parsed; see lib/feed/deepLink.ts).
  // deepLinkPending is the id still waiting to be resolved (consumed
  // exactly once, either by finding it in the loaded list or by fetching
  // it standalone); deepLinkedArticle holds the standalone-fetched result,
  // which REPLACES the normal Feed view entirely while set (see the render
  // below); forceOpenSection is a session-only override so a deep-linked
  // article's date section renders open even if its persisted default is
  // closed, without ever writing that override into localStorage (see
  // Feed.tsx's `open` computation).
  const [deepLinkPending, setDeepLinkPending] = useState<string | null>(() =>
    parseDeepLinkId(globalThis.location?.pathname ?? "", globalThis.location?.hash ?? "")
  );
  const [deepLinkedArticle, setDeepLinkedArticle] = useState<ArticleListItem | null>(null);
  const [forceOpenSection, setForceOpenSection] = useState<DateSection | null>(null);
  const [initialLoadDone, setInitialLoadDone] = useState(false);

  // Task 60: a pathname the SPA gives no meaning to at all (e.g. "/a/" with
  // no id) — wrangler.toml's [assets] not_found_handling still serves this
  // same SPA shell for it, so without this the app silently fell back to
  // rendering the ordinary feed with no indication the URL itself was wrong.
  // Checked once at mount, same spirit as deepLinkPending above.
  const [pathNotFound, setPathNotFound] = useState(() =>
    isUnknownPath(globalThis.location?.pathname ?? "/")
  );

  const setLang = (next: Lang) => {
    setLangState(next);
    writeStoredLang(localStorage, next);
  };

  // Never interpolates the raw error message — localizedErrorMessage maps
  // every known ApiError shape (409 already-ready/duplicate/similar-title,
  // 401, 429, 5xx) to localized copy, and anything else (including a
  // non-ApiError like a network failure) to a generic "something went
  // wrong" string. See lib/errorMessages.ts.
  const showError = (err: unknown) => {
    setToastMessage(`${dict.toastErrorPrefix}: ${localizedErrorMessage(err, dict)}`);
  };

  // The instance is public-read: this only decides which owner-only
  // controls to show (add/archive/delete/retry, the archive toggle) — a
  // visitor's 401 here is expected, not an error to surface as a toast.
  // Re-runs on every fresh load, including the one after a top-level
  // navigation back from /api/admin/login.
  useEffect(() => {
    getAdminMe()
      .then(() => setOwnerModeState(classifyMeOutcome("success")))
      .catch(() => setOwnerModeState(classifyMeOutcome("error")));
  }, []);

  // Powers the empty-Today countdown card (see Feed.tsx/TodayEmptyState.tsx)
  // — fetched once and cached (see loadAgentSchedule), same as the
  // Turnstile site key fetch elsewhere.
  useEffect(() => {
    loadAgentSchedule().then((config) => {
      setAgentHourUtc(config.agentHourUtc);
      setAgentHourUtc2(config.agentHourUtc2);
    });
  }, []);

  // Powers the header's GitHub icon link and the footer's license link
  // (see lib/repoConfig.ts) — fetched once and cached, same convention.
  useEffect(() => {
    loadRepoUrl().then(setRepoUrl);
  }, []);

  // Powers the sidebar/filter-sheet "Subscribe on Telegram" banner (see
  // lib/telegramConfig.ts) — fetched once and cached, same convention.
  useEffect(() => {
    loadTelegramChannelUrl().then(setTelegramChannelUrl);
  }, []);

  // Debounce the raw search input into the value that actually drives fetches.
  useEffect(() => {
    const timer = setTimeout(
      () => dispatchFilter({ type: "set-query", query: searchInput }),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Any filter change is a fresh query: reset pagination and refetch until
  // Today+Yesterday are fully covered (see shouldFetchNextInitialPage) —
  // "Earlier" stays lazy from there, loaded on section-expand/show-more
  // instead (see handleToggleSection/handleShowMore below). Also re-runs
  // once ownerModeState resolves from "loading" — the very first fetch
  // (before /api/admin/me settles) always uses the visitor path, so an
  // owner's feed needs this second pass to pick up the admin-list endpoint
  // instead. A non-empty query in "semantic" mode takes a completely
  // different path (fetchSemanticSearch, no pagination, no tag/source/
  // archived filters — the endpoint doesn't support them) rather than
  // folding into the loop below.
  useEffect(() => {
    let cancelled = false;
    feedLoadRef.current += 1;
    setExpandedId(null);
    setInitialLoadDone(false);

    if (query.trim() !== "" && searchMode === "semantic") {
      // Task 43 Part 3: when the keyword->semantic fallback below just
      // flipped searchMode itself, `articles` already holds its results —
      // skip this effect's own fetch instead of firing a redundant second
      // request for the exact same query.
      if (skipNextSemanticFetchRef.current) {
        skipNextSemanticFetchRef.current = false;
        setInitialLoadDone(true);
        return;
      }
      fetchSemanticSearch(isOwner, query)
        .then((items) => {
          if (cancelled) return;
          setArticles(items);
          setNextCursor(null);
        })
        .catch((err) => {
          if (!cancelled) showError(err);
        })
        .finally(() => {
          if (!cancelled) setInitialLoadDone(true);
        });
      return () => {
        cancelled = true;
      };
    }

    (async () => {
      const result = await fetchInitialPages(
        (cursor) =>
          fetchArticleList(isOwner, {
            limit: PAGE_LIMIT,
            cursor,
            tag: activeTag ?? undefined,
            source: activeSource ?? undefined,
            q: query || undefined,
            archived: archivedView,
          }),
        MAX_INITIAL_PAGES,
        {
          onPage: (accumulated, nextCursor) => {
            setArticles(accumulated);
            setNextCursor(nextCursor);
          },
          isCancelled: () => cancelled,
        },
      );
      // Today+Yesterday were NOT confirmed fully covered within the safety
      // cap — real daily volume is nowhere near this many pages (see
      // MAX_INITIAL_PAGES above), so this only ever fires against a
      // pathological/misconfigured dataset. Never blocks the UI: whatever
      // was loaded still renders, same as reaching the cap silently would.
      if (result.cappedAt !== null) {
        console.warn(JSON.stringify({
          event: "initial_load_page_cap_reached",
          pages: result.cappedAt,
          loaded: result.items.length,
        }));
      }
    })()
      .catch((err) => {
        if (!cancelled) showError(err);
      })
      .finally(() => {
        if (!cancelled) setInitialLoadDone(true);
      });

    return () => {
      cancelled = true;
    };
  }, [query, activeTag, activeSource, archivedView, isOwner, searchMode]);

  // Task 51: server-computed counts, refetched on exactly the same
  // "a fresh query is warranted" triggers as the initial-load effect above
  // (filter/owner-mode change) — deliberately NOT on every feed poll tick,
  // to keep this cheap (see the tick's own effect below, which does its own
  // thing on the anyPending transition instead). The flat semantic-search
  // view has no date sections at all (see isFlatSemanticView in Feed.tsx),
  // so counts are meaningless there — skip the fetch and leave the stale
  // value in place; it's simply unused while that view is showing.
  useEffect(() => {
    if (query.trim() !== "" && searchMode === "semantic") return;
    let cancelled = false;
    fetchArticleCounts(isOwner, {
      tag: activeTag ?? undefined,
      source: activeSource ?? undefined,
      q: query || undefined,
      archived: archivedView,
    })
      .then((counts) => {
        if (!cancelled) setArticleCounts(counts);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn(
          JSON.stringify({ event: "article_counts_fetch_failed", message: String(err) }),
        );
        setArticleCounts(null);
      });
    return () => {
      cancelled = true;
    };
  }, [query, activeTag, activeSource, archivedView, isOwner, searchMode]);

  // Server-computed tag/source facet counts — same fetch triggers as the
  // counts effect above, same semantic-mode carve-out (a global SQL-filtered
  // facet count is meaningless when the visible articles are Vectorize
  // similarity results, not SQL-filtered rows; the tagFacets/sourceFacets
  // useMemo below falls back to computing over `articles` locally in that
  // case). Fixes the bug where the sidebar's tag counts were silently
  // computed over only the currently-loaded articles (Today+Yesterday by
  // default), which looked like "today's tag counts" instead of an all-time
  // total.
  useEffect(() => {
    if (query.trim() !== "" && searchMode === "semantic") return;
    let cancelled = false;
    fetchArticleFacets(isOwner, {
      tag: activeTag ?? undefined,
      source: activeSource ?? undefined,
      q: query || undefined,
      archived: archivedView,
    })
      .then((facets) => {
        if (!cancelled) setArticleFacets(facets);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn(
          JSON.stringify({ event: "article_facets_fetch_failed", message: String(err) }),
        );
        setArticleFacets(null);
      });
    return () => {
      cancelled = true;
    };
  }, [query, activeTag, activeSource, archivedView, isOwner, searchMode]);

  // Task 43 Part 3: a KEYWORD search that comes back empty runs the same
  // query once in SEMANTIC mode in the background; if that finds anything,
  // flip into semantic mode with those results already in hand (see the
  // skipNextSemanticFetchRef check above) and tag them via fallbackQuery so
  // Feed.tsx shows the "no keyword matches — here's what's similar by
  // meaning" heading instead of the normal semantic-matches count line. If
  // semantic finds nothing either, this silently leaves the existing empty
  // state alone — shouldRunSemanticFallback's alreadyAttemptedQuery check
  // means it's never retried for the same query again.
  useEffect(() => {
    if (
      !shouldRunSemanticFallback({
        searchMode,
        query,
        initialLoadDone,
        resultCount: articles.length,
        alreadyAttemptedQuery: fallbackAttemptedForRef.current,
      })
    ) {
      return;
    }

    const trimmed = query.trim();
    fallbackAttemptedForRef.current = trimmed;
    let cancelled = false;
    fetchSemanticSearch(isOwner, query)
      .then((items) => {
        if (cancelled || items.length === 0) return;
        skipNextSemanticFetchRef.current = true;
        setArticles(items);
        setNextCursor(null);
        setFallbackQuery(trimmed);
        setSearchMode("semantic");
      })
      .catch(() => {
        // Best-effort convenience — a failed fallback just leaves the
        // normal empty state showing, same as if it had found nothing.
      });
    return () => {
      cancelled = true;
    };
  }, [searchMode, query, initialLoadDone, articles.length, isOwner]);

  // Task 41 Part A: replaces what used to be one GET /api/articles/:id per
  // pending card, every 4s, independently (N pending == N requests/tick) —
  // now a single feed-level poll refreshes every pending card from one
  // shared snapshot, on the same fast-then-slow cadence (see
  // lib/feedPoll.ts). The effect's own dependency is just the boolean
  // "is anything pending right now", not the `articles` array itself — so
  // it restarts (a fresh fast-phase clock) exactly when a new pending
  // episode begins, and its cleanup stops the timer entirely the instant
  // nothing is pending anymore, rather than re-triggering on every snapshot
  // update the poll itself produces.
  const anyPending = hasPendingArticles(articles);
  // Read via a ref inside the timer closure so a filter/mode change doesn't
  // need to restart this effect (that's already handled by the initial-load
  // effect above) — this poll just always refetches with whatever's current.
  const feedPollParamsRef = useRef({
    isOwner,
    activeTag,
    activeSource,
    query,
    archivedView,
    searchMode,
  });
  feedPollParamsRef.current = { isOwner, activeTag, activeSource, query, archivedView, searchMode };

  useEffect(() => {
    if (!anyPending) return;

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    let cycleStartedAt = Date.now();
    let elapsed = 0;

    const stopTimer = () => {
      if (timerId !== undefined) {
        clearTimeout(timerId);
        timerId = undefined;
      }
    };

    const scheduleNext = () => {
      stopTimer();
      timerId = setTimeout(tick, feedPollDelayMs(elapsed));
    };

    async function tick() {
      const params = feedPollParamsRef.current;
      const feedLoad = feedLoadRef.current;
      // Semantic search has no pagination/pending concept in the same sense
      // (see fetchSemanticSearch) — skip fetching while in that mode; the
      // timer keeps running so it resumes correctly on leaving it.
      const inSemanticMode = params.query.trim() !== "" && params.searchMode === "semantic";
      if (!inSemanticMode) {
        try {
          const res = await fetchArticleList(params.isOwner, {
            limit: PAGE_LIMIT,
            tag: params.activeTag ?? undefined,
            source: params.activeSource ?? undefined,
            q: params.query || undefined,
            archived: params.archivedView,
          });
          if (!cancelled && feedLoad === feedLoadRef.current) {
            setArticles((current) => applyFeedPollSnapshot(current, res.items));
          }
        } catch {
          // A single failed tick isn't fatal — just try again next tick.
        }
      }
      if (cancelled) return;
      elapsed += Date.now() - cycleStartedAt;
      cycleStartedAt = Date.now();
      scheduleNext();
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopTimer();
      } else {
        cycleStartedAt = Date.now();
        scheduleNext();
      }
    };

    if (!document.hidden) scheduleNext();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      stopTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [anyPending]);

  // Task 51: "new articles arrive" (e.g. an agent run finishing, or a
  // manual add resolving) is exactly the anyPending true -> false
  // transition above — refresh counts once when a pending episode settles,
  // rather than on every poll tick (which would defeat the point of "keep
  // it cheap"). Reads current filters via the ref the poll above already
  // maintains, so this doesn't need its own copy.
  const wasPendingRef = useRef(false);
  useEffect(() => {
    if (wasPendingRef.current && !anyPending) {
      const params = feedPollParamsRef.current;
      if (!(params.query.trim() !== "" && params.searchMode === "semantic")) {
        fetchArticleCounts(params.isOwner, {
          tag: params.activeTag ?? undefined,
          source: params.activeSource ?? undefined,
          q: params.query || undefined,
          archived: params.archivedView,
        })
          .then(setArticleCounts)
          .catch((err) => {
            console.warn(
              JSON.stringify({ event: "article_counts_fetch_failed", message: String(err) }),
            );
            setArticleCounts(null);
          });
      }
    }
    wasPendingRef.current = anyPending;
  }, [anyPending]);

  // Resolves the deep link exactly once, after the initial (unfiltered,
  // default-view) load has actually settled — a hash present at mount
  // always lands on the default view first (nothing persists query/filter
  // state across a reload), so waiting for initialLoadDone here is waiting
  // for that one real load, not a filtered one. If the article is already
  // in the loaded page(s), just expand + force its section open (its own
  // ArticleCard scrolls its title into view on the expand transition — see
  // scroll.ts). Otherwise fetch it standalone for the focused single-card
  // view (see the render below).
  useEffect(() => {
    if (!deepLinkPending || !initialLoadDone) return;
    const id = deepLinkPending;

    if (isArticleInList(id, articles)) {
      const found = articles.find((a) => a.id === id)!;
      setForceOpenSection(bucketSection(found.added_at));
      setExpandedId(id);
      setDeepLinkPending(null);
      return;
    }

    let cancelled = false;
    fetchArticleById(isOwner, id)
      .then((article) => {
        if (!cancelled) setDeepLinkedArticle(article);
      })
      .catch(() => {
        // Deleted/bad id — silently fall back to the normal default feed
        // rather than a scary error toast for a stale link.
      })
      .finally(() => {
        if (!cancelled) setDeepLinkPending(null);
      });
    return () => {
      cancelled = true;
    };
  }, [deepLinkPending, initialLoadDone, articles, isOwner]);

  // Resets the visible URL back to "/" — covers both deep-link shapes
  // (the "/a/<id>" path and the legacy "#article-<id>" hash) so a stale
  // deep link never fights the feed's own (in-memory, not URL-driven)
  // filter state on a later reload.
  const clearDeepLinkUrl = () => {
    if (globalThis.location && (globalThis.location.hash || globalThis.location.pathname !== "/")) {
      history.replaceState(null, "", "/");
    }
  };

  // The single place that fully exits a deep-linked article view (or an
  // unknown-path 404 view): clears the URL and every piece of that state, so
  // no earlier caller can leave one piece behind (that gap is what let
  // clicking the logo from "/a/<id>" reset filters but leave
  // deepLinkedArticle mounted and the URL unchanged).
  const resetDeepLink = () => {
    clearDeepLinkUrl();
    setDeepLinkPending(null);
    setDeepLinkedArticle(null);
    setForceOpenSection(null);
    setPathNotFound(false);
  };

  // Any explicit filter/search interaction drops deep-link state — a user
  // who starts filtering clearly isn't interested in the linked article
  // anymore, and leaving the URL as-is would otherwise re-resolve it (or
  // just look stale) the next time initialLoadDone flips. Skips its own
  // first run so mount doesn't immediately clear the very deep link it's
  // meant to resolve.
  const skipFirstDeepLinkClear = useRef(true);
  useEffect(() => {
    if (skipFirstDeepLinkClear.current) {
      skipFirstDeepLinkClear.current = false;
      return;
    }
    resetDeepLink();
  }, [activeTag, activeSource, query, archivedView]);

  const handleBackToFeed = () => {
    resetDeepLink();
  };

  // Task 55: reveals an existing article by re-entering the exact same
  // deep-link resolution the app already runs for a "/a/<id>" page load —
  // if the id happens to already be in the loaded feed, that effect
  // expands it in place (scrolled into view, its date section forced
  // open); otherwise it fetches it standalone for the single-card view.
  // Used by handleAdd below when a duplicate 409 names the existing
  // article instead of erroring.
  const revealDeepLink = (id: string) => {
    if (globalThis.location) history.replaceState(null, "", `/a/${id}`);
    setDeepLinkPending(id);
  };

  const handleShowMore = async () => {
    // Until the initial load settles, `nextCursor` belongs to the previous list
    // or to a page that load is about to fetch itself.
    if (!nextCursor || loadingMore || !initialLoadDone) return;
    const feedLoad = feedLoadRef.current;
    setLoadingMore(true);
    try {
      const res = await fetchArticleList(isOwner, {
        limit: PAGE_LIMIT,
        cursor: nextCursor,
        tag: activeTag ?? undefined,
        source: activeSource ?? undefined,
        q: query || undefined,
        archived: archivedView,
      });
      if (feedLoad !== feedLoadRef.current) return;
      setArticles((current) => [...current, ...res.items]);
      setNextCursor(res.next_cursor);
    } catch (err) {
      if (feedLoad === feedLoadRef.current) showError(err);
    } finally {
      setLoadingMore(false);
    }
  };

  // `currentlyOpen` is the section's *effective* open value at click time
  // (Feed.tsx computes it via isSectionOpenTodayEmptyAware, which may be
  // showing a computed default rather than a persisted choice — e.g.
  // Yesterday auto-opened because Today is empty). Flipping from that
  // effective value, not from the raw (possibly-undefined) stored one, is
  // what makes a user's very first click on such a section actually close
  // it instead of writing `true` right back (see Task 26 Part 0).
  const handleToggleSection = (section: DateSection, currentlyOpen: boolean) => {
    setSectionOpen((current) => {
      const next = { ...current, [section]: !currentlyOpen };
      writeStoredSectionState(localStorage, next);
      return next;
    });
    // Opening "Earlier" for the first time: if it has no items loaded yet
    // (the initial-load loop stopped before ever seeing one — see
    // shouldFetchNextInitialPage) but the server has more to give, this is
    // the trigger that fetches its first page. If a boundary page already
    // handed us some "earlier" items, there's nothing to fetch yet — the
    // user just sees those until they hit "show more".
    if (
      section === "earlier" && !currentlyOpen &&
      shouldFetchOnEarlierExpand(groupArticlesBySection(articles).earlier.length, nextCursor)
    ) {
      handleShowMore();
    }
  };

  const handleAdd = async (url: string, tags: string[]) => {
    try {
      const created = await createArticle({ url, tags, added_via: "manual" as AddedVia });
      setArticles((current) => [
        {
          id: created.id,
          url,
          canonical_url: null,
          title: url,
          source: null,
          author: null,
          published_at: null,
          added_at: new Date().toISOString(),
          added_via: "manual",
          lang_original: null,
          summary_ru: null,
          summary_en: null,
          summary_json: null,
          tags,
          status: created.status,
          archived: false,
          error: null,
          fail_class: null,
          heal_attempts: 0,
          faithfulness_verdict: null,
          faithfulness_json: null,
          faithfulness_checked_at: null,
          embedded_at: null,
          telegram_published_at: null,
          en_generated_at: null,
          image_key: null,
          image_source_url: null,
          image_width: null,
          image_height: null,
          processing_started_at: null,
          faithfulness_enforced_at: null,
          summary_model: null,
        },
        ...current,
      ]);
      setModalOpen(false);
      refreshFailedArticles();
    } catch (err) {
      // Task 55: a duplicate 409 used to be a dead end (a bare error toast
      // even though the server always knows exactly which article it
      // duplicates) — close the dialog and reveal the existing article
      // instead, with a toast naming its state (ready/archived/failed)
      // rather than a generic error.
      const duplicate = extractDuplicateInfo(err);
      if (duplicate) {
        setModalOpen(false);
        revealDeepLink(duplicate.id);
        setToastMessage(duplicateRevealMessage(dict, classifyDuplicateState(duplicate)));
        return;
      }
      showError(err);
    }
  };

  const handleArchiveToggle = async (id: string, archived: boolean) => {
    try {
      const updated = await patchArticle(id, { archived });
      if (archived !== archivedView) {
        setArticles((current) => current.filter((a) => a.id !== id));
      } else {
        setArticles((current) => current.map((a) => (a.id === id ? { ...a, ...updated } : a)));
      }
      refreshFailedArticles();
    } catch (err) {
      showError(err);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteArticle(id);
      setArticles((current) => current.filter((a) => a.id !== id));
      refreshFailedArticles();
    } catch (err) {
      showError(err);
    }
  };

  // Refetches ONE article from the server and merges it into local state —
  // used both when a 409-on-ready retry means the client's view was simply
  // stale (see handleRetry) and by the periodic failed-card refresh below.
  // Returns whether the refetch itself succeeded, so a caller can decide
  // whether a fallback toast is warranted.
  const refetchOneArticle = async (id: string): Promise<boolean> => {
    try {
      const fresh = await getAdminArticle(id);
      setArticles((current) => current.map((a) => (a.id === id ? fresh : a)));
      return true;
    } catch {
      return false;
    }
  };

  // failed cards never poll on their own (unlike pending — see
  // usePendingPoll in ArticleCard.tsx), so a card that self-healed in the
  // background (the hourly healing sweep, see healing.ts) stays showing
  // 'failed' with a stale Retry button until something explicitly re-syncs
  // it. Runs on window focus/tab visibility (see the effect below) and
  // after a successful admin action (see the call sites above/below) —
  // never a polling timer.
  const refreshFailedArticles = async () => {
    const failedIds = pickFailedIds(articles);
    if (failedIds.length === 0) return;
    const results = await Promise.allSettled(failedIds.map((id) => getAdminArticle(id)));
    setArticles((current) => mergeRefreshedArticles(current, failedIds, results));
  };

  // The listener below is registered once (empty deps) and must still see
  // the LATEST refreshFailedArticles (which itself closes over the latest
  // `articles`) — a ref sidesteps re-adding the listener on every render
  // just to keep its closure fresh.
  const refreshFailedArticlesRef = useRef(refreshFailedArticles);
  refreshFailedArticlesRef.current = refreshFailedArticles;

  useEffect(() => {
    if (!isOwner) return;
    const handler = () => {
      if (document.visibilityState === "visible") refreshFailedArticlesRef.current();
    };
    globalThis.addEventListener("focus", handler);
    document.addEventListener("visibilitychange", handler);
    return () => {
      globalThis.removeEventListener("focus", handler);
      document.removeEventListener("visibilitychange", handler);
    };
  }, [isOwner]);

  const handleRetry = async (id: string) => {
    // Guard against a stale client view: if the card's local status isn't
    // actually 'failed' anymore (a background heal completed since the
    // last render), there's nothing to retry — just resync this one row
    // instead of calling an endpoint that by design 409s on a ready
    // article.
    const current = articles.find((a) => a.id === id);
    if (current && current.status !== "failed") {
      await refetchOneArticle(id);
      return;
    }

    try {
      await retryArticle(id);
      setArticles((current) =>
        current.map((a) => (a.id === id ? { ...a, status: "pending", error: null } : a))
      );
      refreshFailedArticles();
    } catch (err) {
      if (classifyApiError(err) === "already-ready") {
        // The server says it's already done — the client's view was
        // stale, not an actual error. Silently sync instead of surfacing
        // a scary toast for a non-problem; only fall back to a neutral
        // error if the resync itself fails too.
        const synced = await refetchOneArticle(id);
        if (!synced) showError(err);
        return;
      }
      showError(err);
    }
  };

  const handleResummarize = async (id: string) => {
    try {
      await resummarizeArticle(id);
      setArticles((current) =>
        current.map((a) => (a.id === id ? { ...a, status: "pending", error: null } : a))
      );
      refreshFailedArticles();
    } catch (err) {
      showError(err);
    }
  };

  const handleArticleUpdate = (updated: ArticleListItem) => {
    setArticles((current) => current.map((a) => (a.id === updated.id ? updated : a)));
  };

  const handleTagClick = (tag: string | null) => dispatchFilter({ type: "set-tag", tag });
  const handleSourceClick = (source: string | null) =>
    dispatchFilter({ type: "set-source", source });
  // The "все"/"all" pill: unlike toggling a single pill off, this resets
  // the whole filter set at once — tag, source, AND the search box, since
  // a visitor landing here from a source/tag filter with no way back
  // (previously the actual bug) should get a genuinely empty feed view.
  const handleClearAll = () => {
    dispatchFilter({ type: "clear-all" });
    setSearchInput("");
  };
  const handleSearchClear = () => {
    setSearchInput("");
    dispatchFilter({ type: "set-query", query: "" });
  };
  // The Hacker News feed: opens the existing source filter in a clean view (no
  // tag/search/archive leftovers) and toggles back off when clicked again.
  const handleHnFeedClick = () => {
    const opening = activeSource !== HACKER_NEWS_SOURCE;
    dispatchFilter({ type: "set-source", source: opening ? HACKER_NEWS_SOURCE : null });
    if (opening) {
      dispatchFilter({ type: "set-tag", tag: null });
      dispatchFilter({ type: "set-query", query: "" });
      setSearchInput("");
      setArchivedView(false);
    }
  };
  // The "clipfeed" wordmark: resets to the default feed view — filters,
  // search, mode, and archived view all clear at once, same spirit as
  // handleClearAll but also covering the two pieces of state that pill
  // doesn't touch (searchMode, archivedView). Section open/closed state is
  // deliberately left alone — it's the user's persisted preference, not
  // part of "back to default". Also exits a deep-linked article view
  // (resetDeepLink) — otherwise clicking the logo from "/a/<id>" cleared
  // filters but left the single-article view mounted and the URL unchanged.
  const handleLogoClick = () => {
    dispatchFilter({ type: "clear-all" });
    setSearchInput("");
    const reset = computeLogoResetState();
    setSearchMode(reset.searchMode);
    setArchivedView(reset.archivedView);
    resetDeepLink();
    globalThis.scrollTo({ top: 0, behavior: "smooth" });
  };

  const tagFacets = useMemo(
    () => articleFacets?.tags ?? computeTagFacets(articles),
    [articleFacets, articles],
  );
  const sourceFacets = useMemo(
    () => articleFacets?.sources ?? computeSourceFacets(articles),
    [articleFacets, articles],
  );
  const pickOfDayId = useMemo(() => findPickOfTheDay(articles)?.id ?? null, [articles]);

  return (
    <>
      <div class="top-strip" />
      <Header
        dict={dict}
        lang={effectiveLang}
        onLogoClick={handleLogoClick}
        onLangChange={setLang}
        theme={theme}
        onThemeToggle={toggleTheme}
        hnFeedActive={activeSource === HACKER_NEWS_SOURCE}
        onHnFeedClick={handleHnFeedClick}
        searchValue={searchInput}
        onSearchChange={setSearchInput}
        onSearchClear={handleSearchClear}
        searchMode={searchMode}
        onSearchModeChange={setSearchMode}
        onAddClick={() => setModalOpen(true)}
        isOwner={isOwner}
        repoUrl={repoUrl}
        telegramChannelUrl={telegramChannelUrl}
        onFiltersClick={() => setFilterSheetOpen(true)}
        activeFilterCount={countActiveFilters(filters)}
      />

      <div class="layout">
        <main class="main-column">
          <ActiveFilterChips
            activeTag={activeTag}
            activeSource={activeSource}
            onClearTag={() => handleTagClick(null)}
            onClearSource={() => handleSourceClick(null)}
            clearTagAria={dict.clearTagFilterAria}
            clearSourceAria={dict.clearSourceFilterAria}
          />

          {pathNotFound
            ? <NotFound dict={dict} onBackToFeed={handleBackToFeed} />
            : deepLinkedArticle
            ? (
              <DeepLinkedArticle
                dict={dict}
                lang={effectiveLang}
                article={deepLinkedArticle}
                isOwner={isOwner}
                onBackToFeed={handleBackToFeed}
                onTagClick={handleTagClick}
                onSourceClick={handleSourceClick}
                onArchiveToggle={handleArchiveToggle}
                onDelete={handleDelete}
                onRetry={handleRetry}
                onResummarize={handleResummarize}
                onArticleUpdate={setDeepLinkedArticle}
              />
            )
            : (
              <Feed
                dict={dict}
                lang={effectiveLang}
                articles={articles}
                expandedId={expandedId}
                onToggleExpand={(id) => setExpandedId((current) => (current === id ? null : id))}
                onTagClick={handleTagClick}
                onSourceClick={handleSourceClick}
                onArchiveToggle={handleArchiveToggle}
                onDelete={handleDelete}
                onRetry={handleRetry}
                onResummarize={handleResummarize}
                onArticleUpdate={handleArticleUpdate}
                hasMore={nextCursor !== null}
                onShowMore={handleShowMore}
                loadingMore={loadingMore}
                archivedView={archivedView}
                pickOfDayId={pickOfDayId}
                isOwner={isOwner}
                sectionOpen={sectionOpen}
                onToggleSection={handleToggleSection}
                forceOpenSection={forceOpenSection}
                isSearching={query.trim() !== ""}
                searchMode={searchMode}
                isSemanticFallback={isShowingSemanticFallback(searchMode, query, fallbackQuery)}
                agentHourUtc={agentHourUtc}
                agentHourUtc2={agentHourUtc2}
                activeTag={activeTag}
                activeSource={activeSource}
                onResetFilters={handleClearAll}
                earlierCount={articleCounts?.earlier ?? null}
              />
            )}
        </main>

        <Sidebar
          dict={dict}
          tags={tagFacets}
          activeTag={activeTag}
          onTagClick={handleTagClick}
          onClearAll={handleClearAll}
          sources={sourceFacets}
          activeSource={activeSource}
          onSourceClick={handleSourceClick}
          totalCount={articleCounts?.total ?? articles.length}
          archivedView={archivedView}
          onArchiveToggle={() => {
            setArchivedView((current) => !current);
          }}
          isOwner={isOwner}
          telegramChannelUrl={telegramChannelUrl}
        />
      </div>

      <FilterSheet
        dict={dict}
        open={filterSheetOpen}
        onClose={() => setFilterSheetOpen(false)}
        tags={tagFacets}
        activeTag={activeTag}
        onTagClick={handleTagClick}
        onClearAll={handleClearAll}
        sources={sourceFacets}
        activeSource={activeSource}
        onSourceClick={handleSourceClick}
        totalCount={articleCounts?.total ?? articles.length}
        archivedView={archivedView}
        onArchiveToggle={() => {
          setArchivedView((current) => !current);
        }}
        isOwner={isOwner}
        telegramChannelUrl={telegramChannelUrl}
      />

      <Footer dict={dict} repoUrl={repoUrl} telegramChannelUrl={telegramChannelUrl} />

      <ScrollToTopButton dict={dict} />

      {modalOpen && isOwner && (
        <AddModal
          dict={dict}
          onClose={() => setModalOpen(false)}
          onSubmit={handleAdd}
        />
      )}

      {toastMessage && <Toast message={toastMessage} onDismiss={() => setToastMessage(null)} />}
    </>
  );
}
