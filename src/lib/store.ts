import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { AlertKind, AlertRule } from "@/lib/kosh/alerts";
import { listingExchange, listingId } from "@/lib/kosh/listing";
import type { JournalTrade } from "@/lib/kosh/journal-stats";
import { journalKey } from "@/lib/kosh/journal-stats";
import type { Holding, Portfolio, JournalEntry, TradeLine, Fundamentals, ImportRecord } from "@/lib/kosh/types";
import { applyHoldingPatch, fillHoldings, mergeHoldings, mergeTradeLines, sanitizeHoldings, sanitizeTrades, upsertHoldings, type FillOpts } from "@/lib/kosh/parse";
import { samplePortfolio, SAMPLE_TRADES } from "@/lib/kosh/sample";
import type { ScreenFilter, SkillRead } from "@/lib/kosh/screens";
import { moveWatchSymbols, TERM_INTERVALS } from "@/lib/kosh/market-data";
import { snapTermHeight } from "@/lib/kosh/term-height";
import { cleanHoldSort } from "@/lib/kosh/instrument-nav";
import { baseSym, storedSymbol } from "@/lib/kosh/sectors";
import type { SymbolBook } from "@/lib/kosh/symbol-map";
import { loadTradeBooks, saveTradeBook } from "@/lib/kosh/trade-book";
import { applyPineCloud, type PineDrop, type SavedPine } from "@/lib/kosh/pine-store";
import {
  applyDrops,
  clampDrops,
  emptyDrops,
  tradeIdentity,
  unionCloudTrades,
  withAlertDrop,
  withHoldingDrop,
  withListDrop,
  withNoteDrop,
  withPortfolioDrop,
  withScreenDrop,
  withSymbolDrop,
  withTradeDrops,
  type CloudDrops,
} from "@/lib/kosh/cloud-state";
import { instrumentDrawKey, mergeDrawBuckets } from "@/lib/kosh/draw-coords";

export type IconId = "k-path" | "bowl" | "twin" | "ledger" | "coin" | "fold";
export const ICON_IDS: IconId[] = ["k-path", "bowl", "twin", "ledger", "coin", "fold"];

export type ThemeId = "dark" | "light";
export type BookNoteSnap = { text: string; at: number; nRead: number; nTotal: number };
export type ImproveRun = {
  portfolioId: string;
  done: number;
  total: number;
  name: string;
  stage: "verdict" | "scan" | "refresh";
  skill?: string;
  error?: string;
};
export type DrawKind = "hline" | "trend" | "ray" | "xline" | "rect" | "fib" | "vline" | "long" | "short" | "channel" | "label";
export type DrawShape = {
  id: string;
  kind: DrawKind;
  t0: number;
  y0: number;
  t1?: number;
  y1?: number;
  y2?: number;
  off?: number;
  label?: string;
};

export type { AlertKind, AlertRule } from "@/lib/kosh/alerts";
export type Recent = { symbol: string; name: string };

export type CandleStyle = "candle" | "bar" | "line" | "area";
export type IndId = "ma20" | "ma50" | "ma200" | "bb" | "ema21" | "vwap" | "rsi" | "macd" | "stoch" | "atr" | "supertrend" | "vp";
export type IndFlags = Record<IndId, boolean>;

export const DEFAULT_INDS: IndFlags = {
  ma20: false,
  ma50: false,
  ma200: false,
  bb: false,
  ema21: false,
  vwap: false,
  rsi: false,
  macd: false,
  stoch: false,
  atr: false,
  supertrend: false,
  vp: false,
};

export type ChartPrefs = {
  style: CandleStyle;
  inds: IndFlags;
  volOn: boolean;
  logScale: boolean;
  showLevels: boolean;
  sessionOn: boolean;
  interval: string;
  lookback: string;
  magnet: boolean;
  structOn: boolean;
  patternsOn: boolean;
  drawOpen: boolean;
  chartMode: "price" | "bench" | "usd";
  /** Benchmark key from BENCH, used when chartMode is bench. */
  chartBench: string;
  chartHeight: number;
  /** Pixel height of the Terminal chart stack. */
  termHeight: number;
  rev: number;
};

export const DEFAULT_CHART_PREFS: ChartPrefs = {
  style: "candle",
  inds: { ...DEFAULT_INDS },
  volOn: true,
  logScale: true,
  showLevels: false,
  sessionOn: true,
  interval: "1D",
  lookback: "1Y",
  magnet: false,
  structOn: false,
  patternsOn: false,
  drawOpen: true,
  chartMode: "price",
  chartBench: "nifty",
  chartHeight: 580,
  termHeight: 520,
  rev: 5,
};

export type NavStyle = "area" | "line" | "step" | "bar" | "columns";
export type NavPrefs = {
  style: NavStyle;
  fill: boolean;
  smaOn: boolean;
  showBench: boolean;
};

export const DEFAULT_NAV_PREFS: NavPrefs = {
  style: "area",
  fill: true,
  smaOn: false,
  showBench: true,
};

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

export function bareSymbol(s: string) {
  return String(s || "")
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, "");
}

export function drawKey(symbol: string, _interval?: string) {
  return instrumentDrawKey(symbol);
}

export function newDrawId() {
  return uid();
}

function migrateDrawings(raw: Record<string, DrawShape[]> | undefined): Record<string, DrawShape[]> {
  return mergeDrawBuckets(raw);
}

export type WatchList = { id: string; name: string; symbols: string[] };

export type DeskLayout = 1 | 2 | 4;
export type DeskPane = { symbol: string; name: string; interval: string };
export type DeskState = {
  layout: DeskLayout;
  panes: [DeskPane, DeskPane, DeskPane, DeskPane];
  syncTf: boolean;
  intelTab: string;
  activePane: 0 | 1 | 2 | 3;
  style: "candle" | "line";
};

export const DEFAULT_PANES: [DeskPane, DeskPane, DeskPane, DeskPane] = [
  { symbol: "RELIANCE", name: "Reliance Industries", interval: "D" },
  { symbol: "^NSEI", name: "Nifty 50", interval: "D" },
  { symbol: "TCS", name: "Tata Consultancy", interval: "D" },
  { symbol: "HDFCBANK", name: "HDFC Bank", interval: "D" },
];

export const DEFAULT_DESK: DeskState = {
  layout: 1,
  panes: DEFAULT_PANES,
  syncTf: false,
  intelTab: "overview",
  activePane: 0,
  style: "candle",
};

const TERM_IDS = new Set(TERM_INTERVALS.map((x) => x.id));

function clampPaneIndex(n: number): 0 | 1 | 2 | 3 {
  if (n === 1 || n === 2 || n === 3) return n;
  return 0;
}

function sanitizePane(raw: Partial<DeskPane> | undefined, fallback: DeskPane): DeskPane {
  const symbol = listingId(raw?.symbol || "") || fallback.symbol;
  const interval = raw?.interval && TERM_IDS.has(raw.interval) ? raw.interval : fallback.interval;
  return { symbol, name: String(raw?.name || fallback.name).slice(0, 80), interval };
}

export function sanitizeDesk(raw?: Partial<DeskState> | null): DeskState {
  const panes: [DeskPane, DeskPane, DeskPane, DeskPane] = [
    sanitizePane(raw?.panes?.[0], DEFAULT_PANES[0]),
    sanitizePane(raw?.panes?.[1], DEFAULT_PANES[1]),
    sanitizePane(raw?.panes?.[2], DEFAULT_PANES[2]),
    sanitizePane(raw?.panes?.[3], DEFAULT_PANES[3]),
  ];
  const layout: DeskLayout = raw?.layout === 2 || raw?.layout === 4 ? raw.layout : 1;
  return {
    layout,
    panes,
    syncTf: Boolean(raw?.syncTf),
    intelTab: String(raw?.intelTab || "overview").slice(0, 24),
    activePane: clampPaneIndex(Number(raw?.activePane) || 0),
    style: raw?.style === "line" ? "line" : "candle",
  };
}

export function isWatched(symbol: string, list: string[]) {
  const n = listingId(symbol);
  return list.some((x) => listingId(x) === n);
}

function defaultWatchlists(symbols: string[] = []): WatchList[] {
  const main = symbols.map((symbol) => listingId(symbol)).filter(Boolean);
  return [
    { id: "main", name: "Main", symbols: main },
    { id: "trade", name: "Trade", symbols: [] },
    { id: "long", name: "Long-term", symbols: [] },
  ];
}

function withDefaultLists(lists: WatchList[], watch: string[] = []): WatchList[] {
  if (!lists.length) return defaultWatchlists(watch);
  if (lists.length >= 2) return lists;
  const haveId = new Set(lists.map((l) => l.id));
  const haveName = new Set(lists.map((l) => l.name.toLowerCase()));
  const extras = defaultWatchlists().filter(
    (d) => d.id !== "main" && !haveId.has(d.id) && !haveName.has(d.name.toLowerCase()),
  );
  return extras.length ? [...lists, ...extras] : lists;
}

export type DeepFundSnap = { fund: Fundamentals; at: number; sources: string[] };

type KoshState = {
  portfolios: Portfolio[];
  iconId: IconId;
  theme: ThemeId;
  watch: string[];
  watchlists: WatchList[];
  activeWatchId: string;
  desk: DeskState;
  recents: Recent[];
  alerts: AlertRule[];
  journal: JournalEntry[];
  journalTrades: JournalTrade[];
  drawings: Record<string, DrawShape[]>;
  customScreens: ScreenFilter[];
  skillReads: Record<string, SkillRead>;
  bookNotes: Record<string, BookNoteSnap>;
  improveRun: ImproveRun | null;
  qualitySeed: string[];
  tourDone: boolean;
  /** null means every current portfolio is in the combined total. */
  combineIds: string[] | null;
  chartPrefs: ChartPrefs;
  navPrefs: NavPrefs;
  watchSorts: Record<string, { key: "last" | "chg" | "chgPct"; dir: "asc" | "desc" }>;
  overviewHoldSort: { key: "name" | "last" | "chg" | "chgPct"; dir: "asc" | "desc" } | null;
  overviewWatchSorts: Record<string, { key: "name" | "last" | "chg" | "chgPct"; dir: "asc" | "desc" }>;
  deepFunds: Record<string, DeepFundSnap>;
  symbolAliases: Record<string, string>;
  symbolSkips: string[];
  cloudDrops: CloudDrops;
  tradeCounts: Record<string, number>;
  tradeError: string | null;
  tradesReady: boolean;
  confirmSymbol: (from: string, to: string, name?: string) => void;
  skipSymbol: (symbol: string) => void;
  hydrate: (ports: Portfolio[]) => void;
  setIconId: (id: IconId) => void;
  setTheme: (t: ThemeId) => void;
  addPortfolio: (name: string, holdings?: Holding[], bench?: string, trades?: TradeLine[]) => string;
  renamePortfolio: (id: string, name: string) => void;
  duplicatePortfolio: (id: string, name?: string) => string | null;
  deletePortfolio: (id: string) => void;
  setBench: (id: string, bench: string) => void;
  setIncludeCommodities: (id: string, on: boolean) => void;
  addHoldings: (id: string, incoming: Holding[]) => void;
  fillHoldings: (id: string, incoming: Holding[], opts?: FillOpts) => void;
  upsertHoldings: (id: string, incoming: Holding[]) => void;
  updateHolding: (id: string, symbol: string, patch: Partial<Holding>) => void;
  removeHolding: (id: string, symbol: string) => void;
  replaceHoldings: (id: string, holdings: Holding[]) => void;
  setTrades: (id: string, trades: TradeLine[]) => void;
  mergeTrades: (id: string, trades: TradeLine[]) => void;
  recordImport: (id: string, rec: ImportRecord) => void;
  rememberPathFacts: (id: string, facts: import("@/lib/kosh/types").PathPriceFact[]) => void;
  setDeepFund: (symbol: string, snap: DeepFundSnap) => void;
  setDeepFunds: (rows: Record<string, DeepFundSnap>) => void;
  applyCloud: (doc: {
    portfolios: Portfolio[];
    watchlists: WatchList[];
    activeWatchId: string;
    customScreens: ScreenFilter[];
    desk: DeskState | null;
    chartPrefs: Partial<ChartPrefs>;
    alerts: AlertRule[];
    journal: JournalEntry[];
    journalTrades?: JournalTrade[];
    bookNotes: Record<string, BookNoteSnap>;
    deepFunds: Record<string, DeepFundSnap>;
    symbolAliases?: Record<string, string>;
    symbolSkips?: string[];
    drops?: CloudDrops;
    pineScripts?: SavedPine[];
    pineActive?: string[];
    pineActiveAt?: number;
    pineDrops?: PineDrop[];
  }) => void;
  toggleWatch: (symbol: string) => void;
  addToWatchList: (id: string, symbol: string) => void;
  addWatchList: (name: string) => string;
  renameWatchList: (id: string, name: string) => void;
  deleteWatchList: (id: string) => void;
  setActiveWatchId: (id: string) => void;
  moveWatch: (fromIdx: number, toIdx: number) => void;
  setDesk: (d: DeskState) => void;
  patchDesk: (p: Partial<DeskState>) => void;
  setDeskSymbol: (symbol: string, name?: string) => void;
  setDeskPane: (index: number, patch: Partial<DeskPane>) => void;
  pushRecent: (r: Recent) => void;
  addAlert: (a: Omit<AlertRule, "id">) => void;
  patchAlert: (id: string, patch: Partial<AlertRule>) => void;
  removeAlert: (id: string) => void;
  addJournal: (e: Omit<JournalEntry, "id" | "at"> & { at?: number }) => void;
  removeJournal: (id: string) => void;
  saveJournalTrade: (t: Omit<JournalTrade, "id" | "updatedAt" | "importKey"> & { id?: string }) => void;
  removeJournalTrade: (id: string) => void;
  importJournalTrades: (rows: JournalTrade[]) => number;
  setDrawings: (symbol: string, shapes: DrawShape[]) => void;
  saveCustomScreen: (f: ScreenFilter) => void;
  removeCustomScreen: (name: string) => void;
  setSkillRead: (r: SkillRead) => void;
  setSkillReads: (rows: SkillRead[]) => void;
  setBookNote: (portfolioId: string, note: BookNoteSnap) => void;
  setImproveRun: (run: ImproveRun | null) => void;
  setQualitySeed: (names: string[]) => void;
  setTourDone: (on: boolean) => void;
  setCombineIds: (ids: string[] | null) => void;
  patchChartPrefs: (p: Omit<Partial<ChartPrefs>, "inds"> & { inds?: Partial<IndFlags> }) => void;
  patchNavPrefs: (p: Partial<NavPrefs>) => void;
  setWatchSort: (id: string, sort: { key: "last" | "chg" | "chgPct"; dir: "asc" | "desc" } | null) => void;
  setOverviewHoldSort: (sort: { key: "name" | "last" | "chg" | "chgPct"; dir: "asc" | "desc" } | null) => void;
  setOverviewWatchSort: (
    id: string,
    sort: { key: "name" | "last" | "chg" | "chgPct"; dir: "asc" | "desc" } | null,
  ) => void;
};

function bookFrom(s: { symbolAliases?: Record<string, string>; symbolSkips?: string[] }): SymbolBook {
  return { aliases: s.symbolAliases || {}, skips: s.symbolSkips || [] };
}

function saveBook(id: string, trades: TradeLine[]) {
  void saveTradeBook(id, trades).catch(() => {
    useKosh.setState({
      tradeError: "The trade book could not be saved. It is still open and the previous save was not wiped.",
    });
  });
}

export const useKosh = create<KoshState>()(
  persist(
    (set, get) => ({
      portfolios: [samplePortfolio()],
      iconId: "k-path",
      theme: "dark",
      watch: [],
      watchlists: defaultWatchlists(),
      activeWatchId: "main",
      desk: DEFAULT_DESK,
      recents: [],
      alerts: [],
      journal: [],
      journalTrades: [],
      drawings: {},
      customScreens: [],
      skillReads: {},
      bookNotes: {},
      improveRun: null,
      qualitySeed: [],
      tourDone: false,
      combineIds: null,
      chartPrefs: { ...DEFAULT_CHART_PREFS, inds: { ...DEFAULT_INDS } },
      navPrefs: { ...DEFAULT_NAV_PREFS },
      watchSorts: {},
      overviewHoldSort: null,
      overviewWatchSorts: {},
      deepFunds: {},
      symbolAliases: {},
      symbolSkips: [],
      cloudDrops: emptyDrops(),
      tradeCounts: {},
      tradeError: null,
      tradesReady: false,
      hydrate: (ports) => {
        if (ports.length)
          set({
            portfolios: ports.map((p) => ({
              ...p,
              holdings: sanitizeHoldings(p.holdings || [], bookFrom(get())),
              trades: sanitizeTrades(p.trades),
            })),
          });
      },
      setIconId: (iconId) => set({ iconId }),
      setTheme: (theme) => set({ theme }),
      addPortfolio: (name, holdings = [], bench = "nifty", trades = []) => {
        const id = uid();
        set({
          portfolios: [
            {
              id,
              name: name || "Main",
              holdings: sanitizeHoldings(holdings, bookFrom(get())),
              bench,
              includeCommodities: true,
              trades: sanitizeTrades(trades),
            },
            ...get().portfolios,
          ],
        });
        return id;
      },
      renamePortfolio: (id, name) =>
        set({ portfolios: get().portfolios.map((p) => (p.id === id ? { ...p, name } : p)) }),
      duplicatePortfolio: (id, name) => {
        const p = get().portfolios.find((x) => x.id === id);
        if (!p) return null;
        const wanted = (name || `${p.name} Copy`).trim();
        if (!wanted) return null;
        const taken = get().portfolios.some((x) => x.name.trim().toLowerCase() === wanted.toLowerCase());
        if (taken) return null;
        const newId = uid();
        const holdings = sanitizeHoldings(
          p.holdings.map((h) => ({ ...h, lots: h.lots?.map((lot) => ({ ...lot })) })),
          bookFrom(get()),
        );
        set({
          portfolios: [
            {
              id: newId,
              name: wanted,
              holdings,
              bench: p.bench,
              includeCommodities: p.includeCommodities,
              trades: [],
              updatedAt: Date.now(),
            },
            ...get().portfolios,
          ],
        });
        return newId;
      },
      deletePortfolio: (id) => {
        const at = Date.now();
        set({
          portfolios: get().portfolios.filter((p) => p.id !== id),
          cloudDrops: withPortfolioDrop(get().cloudDrops, id, at),
        });
      },
      setBench: (id, bench) =>
        set({ portfolios: get().portfolios.map((p) => (p.id === id ? { ...p, bench } : p)) }),
      setIncludeCommodities: (id, on) =>
        set({
          portfolios: get().portfolios.map((p) => (p.id === id ? { ...p, includeCommodities: on } : p)),
        }),
      addHoldings: (id, incoming) =>
        set({
          portfolios: get().portfolios.map((p) =>
            p.id === id ? { ...p, holdings: mergeHoldings(p.holdings, sanitizeHoldings(incoming, bookFrom(get()))), updatedAt: Date.now() } : p,
          ),
        }),
      fillHoldings: (id, incoming, opts) =>
        set({
          portfolios: get().portfolios.map((p) =>
            p.id === id ? { ...p, holdings: fillHoldings(sanitizeHoldings(p.holdings, bookFrom(get())), incoming, opts), updatedAt: Date.now() } : p,
          ),
        }),
      upsertHoldings: (id, incoming) =>
        set({
          portfolios: get().portfolios.map((p) =>
            p.id === id ? { ...p, holdings: upsertHoldings(sanitizeHoldings(p.holdings, bookFrom(get())), incoming), updatedAt: Date.now() } : p,
          ),
        }),
      updateHolding: (id, symbol, patch) =>
        set({
          portfolios: get().portfolios.map((p) =>
            p.id === id
              ? {
                  ...p,
                  updatedAt: Date.now(),
                  holdings: p.holdings.map((h) =>
                    h.symbol === symbol ? applyHoldingPatch({ ...h, updatedAt: Date.now() }, patch) : h,
                  ),
                }
              : p,
          ),
        }),
      removeHolding: (id, symbol) => {
        const at = Date.now();
        set({
          cloudDrops: withHoldingDrop(get().cloudDrops, { portfolioId: id, symbol, at }),
          portfolios: get().portfolios.map((p) =>
            p.id === id ? { ...p, updatedAt: at, holdings: p.holdings.filter((h) => h.symbol !== symbol) } : p,
          ),
        });
      },
      replaceHoldings: (id, holdings) => {
        const clean = sanitizeHoldings(holdings || [], bookFrom(get()));
        const prev = get().portfolios.find((p) => p.id === id);
        const nextSyms = new Set(clean.map((h) => h.symbol));
        const at = Date.now();
        let drops = get().cloudDrops;
        for (const h of prev?.holdings || []) {
          if (!nextSyms.has(h.symbol)) drops = withHoldingDrop(drops, { portfolioId: id, symbol: h.symbol, at });
        }
        set({
          cloudDrops: drops,
          portfolios: get().portfolios.map((p) => (p.id === id ? { ...p, holdings: clean, updatedAt: at } : p)),
        });
      },
      setTrades: (id, trades) => {
        const prev = get().portfolios.find((p) => p.id === id);
        const next = sanitizeTrades(trades);
        const nextKeys = new Set(next.map((t) => tradeIdentity(t)));
        const at = Date.now();
        const removed = (prev?.trades || [])
          .map((t) => tradeIdentity(t))
          .filter((key) => !nextKeys.has(key))
          .map((key) => ({ portfolioId: id, key, at }));
        set({
          tradeError: null,
          tradeCounts: { ...get().tradeCounts, [id]: next.length },
          cloudDrops: removed.length ? withTradeDrops(get().cloudDrops, removed) : get().cloudDrops,
          portfolios: get().portfolios.map((p) => (p.id === id ? { ...p, trades: next, updatedAt: at } : p)),
        });
        saveBook(id, next);
      },
      mergeTrades: (id, trades) => {
        const portfolios = get().portfolios.map((p) =>
          p.id === id ? { ...p, trades: mergeTradeLines(p.trades || [], sanitizeTrades(trades)), updatedAt: Date.now() } : p,
        );
        const next = portfolios.find((p) => p.id === id)?.trades || [];
        set({
          portfolios,
          tradeError: null,
          tradeCounts: { ...get().tradeCounts, [id]: next.length },
        });
        saveBook(id, next);
      },
      recordImport: (id, rec) =>
        set({
          portfolios: get().portfolios.map((p) =>
            p.id === id ? { ...p, imports: [rec, ...(p.imports || [])].slice(0, 40) } : p,
          ),
        }),
      rememberPathFacts: (id, facts) => {
        if (!id || !facts?.length) return;
        set({
          portfolios: get().portfolios.map((p) => {
            if (p.id !== id) return p;
            const map = new Map((p.pathFacts || []).map((f) => [`${f.symbol}|${f.date}`, f]));
            for (const f of facts) {
              if (!f?.date || !(f.price > 0) || !/^https?:\/\//i.test(f.sourceUrl || "")) continue;
              map.set(`${f.symbol}|${f.date}`, f);
            }
            return { ...p, pathFacts: [...map.values()].slice(0, 400), updatedAt: Date.now() };
          }),
        });
      },
      setDeepFund: (symbol, snap) =>
        set({
          deepFunds: { ...get().deepFunds, [bareSymbol(symbol)]: snap },
        }),
      setDeepFunds: (rows) =>
        set({
          deepFunds: { ...get().deepFunds, ...rows },
        }),
      applyCloud: (doc) => {
        const lists = withDefaultLists(doc.watchlists?.length ? doc.watchlists : get().watchlists, get().watch);
        const activeWatchId = lists.some((l) => l.id === doc.activeWatchId) ? doc.activeWatchId : lists[0].id;
        const watch = (lists.find((l) => l.id === activeWatchId) || lists[0]).symbols;
        const portfolios = doc.portfolios?.length
          ? doc.portfolios.map((p) => ({
              ...p,
              holdings: sanitizeHoldings(p.holdings || [], bookFrom(doc)),
              trades: sanitizeTrades(p.trades),
            }))
          : get().portfolios;
        const tradeCounts = { ...get().tradeCounts };
        for (const p of portfolios) tradeCounts[p.id] = Math.max(tradeCounts[p.id] || 0, p.trades?.length || 0);
        set({
          portfolios,
          tradeCounts,
          symbolAliases: doc.symbolAliases || get().symbolAliases,
          symbolSkips: doc.symbolSkips || get().symbolSkips,
          watchlists: lists,
          activeWatchId,
          watch,
          customScreens: doc.customScreens || get().customScreens,
          desk: doc.desk ? sanitizeDesk(doc.desk) : get().desk,
          chartPrefs: {
            ...get().chartPrefs,
            ...doc.chartPrefs,
            termHeight: snapTermHeight(doc.chartPrefs?.termHeight ?? get().chartPrefs.termHeight),
            inds: get().chartPrefs.inds,
          },
          alerts: doc.alerts || get().alerts,
          journal: doc.journal || get().journal,
          journalTrades: doc.journalTrades?.length ? doc.journalTrades : get().journalTrades,
          bookNotes: doc.bookNotes || get().bookNotes,
          deepFunds: (doc.deepFunds || get().deepFunds) as KoshState["deepFunds"],
          cloudDrops: doc.drops || get().cloudDrops || emptyDrops(),
        });
        applyPineCloud(doc);
        const incoming = portfolios.filter((p) => p.id !== "sample");
        void (async () => {
          try {
            const books = await loadTradeBooks();
            const merged = incoming.map((p) => {
              const trades = applyDrops(
                { ...p, trades: unionCloudTrades(books[p.id], p.trades) },
                useKosh.getState().cloudDrops,
              ).trades;
              return trades?.length || p.trades?.length ? { ...p, trades: trades || [] } : p;
            });
            if (merged.some((p, i) => (p.trades?.length || 0) !== (incoming[i]?.trades?.length || 0))) {
              useKosh.setState((s) => ({
                portfolios: s.portfolios.map((p) => merged.find((m) => m.id === p.id) || p),
                tradeCounts: {
                  ...s.tradeCounts,
                  ...Object.fromEntries(merged.map((p) => [p.id, p.trades?.length || s.tradeCounts[p.id] || 0])),
                },
              }));
            }
            for (const p of merged) {
              if (p.trades?.length) await saveTradeBook(p.id, p.trades);
            }
          } catch {
            useKosh.setState({
              tradeError: "The trade book could not be saved. It is still open and the previous save was not wiped.",
            });
          }
        })();
      },
      toggleWatch: (symbol) => {
        const n = listingId(symbol);
        const id = get().activeWatchId;
        const lists = get().watchlists.length ? get().watchlists : defaultWatchlists(get().watch);
        const next = lists.map((l) => {
          if (l.id !== id) return l;
          const cur = l.symbols.map((item) => listingId(item));
          return { ...l, symbols: cur.includes(n) ? cur.filter((x) => x !== n) : [n, ...cur].slice(0, 500) };
        });
        const active = next.find((l) => l.id === id) || next[0];
        const removing = (lists.find((l) => l.id === id)?.symbols || []).map((item) => listingId(item)).includes(n);
        set({
          watchlists: next,
          watch: active?.symbols || [],
          activeWatchId: active?.id || id,
          cloudDrops: removing ? withSymbolDrop(get().cloudDrops, { listId: id, symbol: n, at: Date.now() }) : get().cloudDrops,
        });
      },
      addToWatchList: (listId, symbol) => {
        const n = listingId(symbol);
        if (!n) return;
        const lists = get().watchlists.length ? get().watchlists : defaultWatchlists(get().watch);
        const next = lists.map((list) => {
          if (list.id !== listId) return list;
          const cur = list.symbols.map((item) => listingId(item));
          return cur.includes(n) ? list : { ...list, symbols: [n, ...cur].slice(0, 500) };
        });
        const active = next.find((list) => list.id === get().activeWatchId) || next[0];
        set({ watchlists: next, watch: active?.symbols || [], activeWatchId: active?.id || get().activeWatchId });
      },
      addWatchList: (name) => {
        const id = uid();
        const lists = get().watchlists.length ? get().watchlists : defaultWatchlists(get().watch);
        const row: WatchList = { id, name: (name || "List").slice(0, 32), symbols: [] };
        set({ watchlists: [...lists, row].slice(0, 100), activeWatchId: id, watch: [] });
        return id;
      },
      renameWatchList: (id, name) =>
        set({
          watchlists: get().watchlists.map((l) => (l.id === id ? { ...l, name: name.slice(0, 32) } : l)),
        }),
      deleteWatchList: (id) => {
        const lists = get().watchlists.filter((l) => l.id !== id);
        const next = lists.length ? lists : defaultWatchlists();
        const active = next.find((l) => l.id === get().activeWatchId) || next[0];
        set({
          watchlists: next,
          activeWatchId: active.id,
          watch: active.symbols,
          cloudDrops: withListDrop(get().cloudDrops, id, Date.now()),
        });
      },
      setActiveWatchId: (id) => {
        const lists = get().watchlists;
        const active = lists.find((l) => l.id === id);
        if (!active) return;
        set({ activeWatchId: id, watch: active.symbols });
      },
      moveWatch: (fromIdx, toIdx) => {
        const id = get().activeWatchId;
        const next = get().watchlists.map((l) =>
          l.id === id ? { ...l, symbols: moveWatchSymbols(l.symbols, fromIdx, toIdx) } : l,
        );
        const active = next.find((l) => l.id === id);
        set({ watchlists: next, watch: active?.symbols || [] });
      },
      setDesk: (d) => set({ desk: sanitizeDesk(d) }),
      patchDesk: (p) => set({ desk: sanitizeDesk({ ...get().desk, ...p, panes: p.panes || get().desk.panes }) }),
      setDeskSymbol: (symbol, name) => {
        const n = listingId(symbol);
        if (!n) return;
        const desk = get().desk;
        const i = desk.activePane;
        const panes = desk.panes.map((pane, idx) =>
          idx === i ? { ...pane, symbol: n, name: name || pane.name } : pane,
        ) as DeskState["panes"];
        set({ desk: { ...desk, panes } });
      },
      setDeskPane: (index, patch) => {
        const desk = get().desk;
        const i = clampPaneIndex(index);
        const panes = desk.panes.map((pane, idx) => (idx === i ? sanitizePane({ ...pane, ...patch }, pane) : pane)) as DeskState["panes"];
        let next = { ...desk, panes, activePane: i };
        if (desk.syncTf && patch.interval) {
          next = {
            ...next,
            panes: panes.map((pane) => ({ ...pane, interval: patch.interval as string })) as DeskState["panes"],
          };
        }
        set({ desk: sanitizeDesk(next) });
      },
      pushRecent: (r) => {
        const n = listingId(r.symbol);
        const rest = get().recents.filter((x) => listingId(x.symbol) !== n);
        set({ recents: [{ symbol: n, name: r.name }, ...rest].slice(0, 12) });
      },
      addAlert: (a) =>
        set({
          alerts: [
            {
              ...a,
              id: uid(),
              symbol: listingId(a.symbol),
              exchange: a.exchange || listingExchange(a.symbol),
              kind: a.kind || "price",
              status: a.status || "active",
              createdAt: a.createdAt || Date.now(),
              history: a.history || [],
            },
            ...get().alerts,
          ].slice(0, 500),
        }),
      patchAlert: (id, patch) =>
        set({
          alerts: (get().alerts || []).map((row) => (row.id === id ? { ...row, ...patch, id: row.id, symbol: row.symbol } : row)),
        }),
      removeAlert: (id) =>
        set({
          alerts: (get().alerts || []).filter((x) => x.id !== id),
          cloudDrops: withAlertDrop(get().cloudDrops, id, Date.now()),
        }),
      addJournal: (e) =>
        set({
          journal: [
            {
              id: uid(),
              symbol: listingId(e.symbol),
              note: String(e.note || "").slice(0, 400),
              setup: String(e.setup || "").slice(0, 80),
              price: Number(e.price) || 0,
              at: e.at || Date.now(),
            },
            ...get().journal,
          ].slice(0, 2000),
        }),
      removeJournal: (id) =>
        set({
          journal: (get().journal || []).filter((x) => x.id !== id),
          cloudDrops: withNoteDrop(get().cloudDrops, id, Date.now()),
        }),
      saveJournalTrade: (t) => {
        const symbol = listingId(t.symbol);
        const exchange = t.exchange || (listingExchange(symbol) === "BSE" ? "BSE" : "NSE");
        const next: JournalTrade = {
          ...t,
          id: t.id || uid(),
          symbol,
          exchange,
          name: t.name || symbol,
          strategy: String(t.strategy || "").slice(0, 80),
          notes: String(t.notes || "").slice(0, 500),
          chartRef: String(t.chartRef || "").slice(0, 200),
          tags: (t.tags || []).slice(0, 8),
          behaviour: (t.behaviour || []).slice(0, 8),
          fees: Number(t.fees) || 0,
          taxes: Number(t.taxes) || 0,
          slippage: Number(t.slippage) || 0,
          importKey: journalKey({ ...t, symbol, exchange }),
          updatedAt: Date.now(),
        };
        const rows = get().journalTrades || [];
        set({ journalTrades: [next, ...rows.filter((row) => row.id !== next.id)].slice(0, 2000) });
      },
      removeJournalTrade: (id) => set({ journalTrades: (get().journalTrades || []).filter((row) => row.id !== id) }),
      importJournalTrades: (rows) => {
        const have = new Set((get().journalTrades || []).map((row) => row.importKey || journalKey(row)));
        const fresh = rows.filter((row) => row.importKey && !have.has(row.importKey));
        if (fresh.length) set({ journalTrades: [...fresh, ...(get().journalTrades || [])].slice(0, 2000) });
        return fresh.length;
      },
      setDrawings: (symbol, shapes) =>
        set({ drawings: { ...get().drawings, [drawKey(symbol)]: shapes.slice(0, 80) } }),
      saveCustomScreen: (f) =>
        set({
          customScreens: [f, ...get().customScreens.filter((x) => x.name !== f.name)].slice(0, 200),
        }),
      removeCustomScreen: (name) =>
        set({
          customScreens: get().customScreens.filter((x) => x.name !== name),
          cloudDrops: withScreenDrop(get().cloudDrops, name, Date.now()),
        }),
      setSkillRead: (r) =>
        set({ skillReads: { ...get().skillReads, [bareSymbol(r.symbol)]: r } }),
      setSkillReads: (rows) =>
        set({
          skillReads: {
            ...get().skillReads,
            ...Object.fromEntries(rows.map((r) => [bareSymbol(r.symbol), r])),
          },
        }),
      setBookNote: (portfolioId, note) =>
        set({ bookNotes: { ...get().bookNotes, [portfolioId]: note } }),
      setImproveRun: (improveRun) => set({ improveRun }),
      setQualitySeed: (names) =>
        set({ qualitySeed: names.map(bareSymbol).filter(Boolean).slice(0, 6) }),
      setTourDone: (tourDone) => set({ tourDone }),
      setCombineIds: (combineIds) => set({ combineIds }),
      patchChartPrefs: (p) =>
        set((s) => ({
          chartPrefs: {
            ...s.chartPrefs,
            ...p,
            inds: p.inds ? { ...s.chartPrefs.inds, ...p.inds } : s.chartPrefs.inds,
            chartHeight: Math.max(360, Math.min(900, p.chartHeight ?? s.chartPrefs.chartHeight ?? 580)),
            termHeight: snapTermHeight(p.termHeight ?? s.chartPrefs.termHeight ?? 560),
            chartBench: p.chartBench ? p.chartBench : s.chartPrefs.chartBench,
          },
        })),
      patchNavPrefs: (p) => set((s) => ({ navPrefs: { ...s.navPrefs, ...p } })),
      setWatchSort: (id, sort) =>
        set((s) => {
          const next = { ...s.watchSorts };
          if (!sort) delete next[id];
          else next[id] = sort;
          return { watchSorts: next };
        }),
      setOverviewHoldSort: (sort) => set({ overviewHoldSort: sort }),
      setOverviewWatchSort: (id, sort) =>
        set((s) => {
          const next = { ...s.overviewWatchSorts };
          if (!sort) delete next[id];
          else next[id] = sort;
          return { overviewWatchSorts: next };
        }),
      confirmSymbol: (from, to, name) => {
        const target = storedSymbol(to);
        const source = storedSymbol(from);
        if (!target || !source) return;
        const aliases = { ...get().symbolAliases, [source]: target, [baseSym(source)]: target };
        const portfolios = get().portfolios.map((p) => ({
          ...p,
          updatedAt: Date.now(),
          holdings: p.holdings.map((h) =>
            h.symbol === source || baseSym(h.symbol) === baseSym(source)
              ? { ...h, symbol: target, name: name || h.name, updatedAt: Date.now() }
              : h,
          ),
          trades: (p.trades || []).map((t) =>
            t.symbol === source || baseSym(t.symbol) === baseSym(source) ? { ...t, symbol: target, name: name || t.name } : t,
          ),
        }));
        set({
          symbolAliases: aliases,
          symbolSkips: get().symbolSkips.filter((s) => s !== source && s !== baseSym(source)),
          portfolios,
        });
        for (const p of portfolios) saveBook(p.id, p.trades || []);
      },
      skipSymbol: (symbol) => {
        const key = storedSymbol(symbol);
        if (!key || get().symbolSkips.includes(key)) return;
        set({ symbolSkips: [...get().symbolSkips, key] });
      },
    }),
    {
      name: "kosh-v2",
      partialize: (state) => {
        const { tradeError: _tradeError, tradesReady: _tradesReady, ...rest } = state;
        return {
          ...rest,
          portfolios: state.portfolios.map((p) => ({ ...p, trades: [] as TradeLine[] })),
        };
      },
      onRehydrateStorage: () => (state) => {
        const seeded = state?.portfolios || [];
        void (async () => {
          try {
            const books = await loadTradeBooks();
            for (const p of seeded) {
              if (p.id !== "sample" && p.trades?.length && !books[p.id]?.length) await saveTradeBook(p.id, p.trades);
            }
            const again = await loadTradeBooks();
            useKosh.setState((s) => ({
              tradesReady: true,
              tradeError: null,
              portfolios: s.portfolios.map((p) => {
                const extra = again[p.id];
                if (!extra?.length) return p;
                if (p.trades?.length) return p;
                return { ...p, trades: sanitizeTrades(extra) };
              }),
              tradeCounts: {
                ...s.tradeCounts,
                ...Object.fromEntries(Object.entries(again).map(([id, rows]) => [id, rows.length])),
              },
            }));
          } catch {
            useKosh.setState({
              tradesReady: true,
              tradeError: "Could not read the saved trade book. Nothing was cleared.",
            });
          }
        })();
      },
      merge: (persisted, current) => {
        const p = (persisted || {}) as Partial<KoshState>;
        const watchlists = withDefaultLists(
          p.watchlists && p.watchlists.length ? p.watchlists : defaultWatchlists(p.watch || []),
          p.watch || [],
        );
        const activeWatchId =
          p.activeWatchId && watchlists.some((l) => l.id === p.activeWatchId)
            ? p.activeWatchId
            : watchlists[0].id;
        const watch = (watchlists.find((l) => l.id === activeWatchId) || watchlists[0]).symbols;
        return {
          ...current,
          ...p,
          theme: p.theme === "light" ? "light" : "dark",
          watch,
          watchlists,
          activeWatchId,
          desk: sanitizeDesk(p.desk),
          recents: p.recents || [],
          alerts: p.alerts || [],
          journal: p.journal || [],
          journalTrades: p.journalTrades || [],
          drawings: migrateDrawings(p.drawings),
          customScreens: p.customScreens || [],
          skillReads: p.skillReads || {},
          bookNotes: p.bookNotes || {},
          improveRun: null,
          qualitySeed: p.qualitySeed || [],
          tourDone: Boolean(p.tourDone),
          combineIds: Array.isArray(p.combineIds) ? p.combineIds.filter((id) => typeof id === "string").slice(0, 80) : null,
          chartPrefs: (() => {
            const old = (p.chartPrefs || {}) as Partial<ChartPrefs>;
            const migrated = (old.rev ?? 0) >= 3;
            return {
              ...DEFAULT_CHART_PREFS,
              ...old,
              inds: { ...DEFAULT_INDS, ...(old.inds || {}) },
              logScale: migrated ? Boolean(old.logScale) : true,
              showLevels: old.showLevels === true,
              magnet: old.magnet === true,
              structOn: old.structOn === true,
              patternsOn: old.patternsOn === true,
              drawOpen: old.drawOpen !== false,
              chartMode: old.chartMode === "bench" || old.chartMode === "usd" ? old.chartMode : "price",
              chartBench: old.chartBench || "nifty",
              chartHeight: Math.max(360, Math.min(900, old.chartHeight || 580)),
              termHeight: snapTermHeight(old.termHeight || 560),
              rev: 5,
            };
          })(),
          navPrefs: { ...DEFAULT_NAV_PREFS, ...(p.navPrefs || {}) },
          watchSorts: p.watchSorts || {},
          overviewHoldSort: cleanHoldSort(p.overviewHoldSort),
          overviewWatchSorts: p.overviewWatchSorts || {},
          deepFunds: p.deepFunds || {},
          symbolAliases: p.symbolAliases || {},
          symbolSkips: p.symbolSkips || [],
          cloudDrops: clampDrops(p.cloudDrops),
          tradeCounts: p.tradeCounts || {},
          tradeError: null,
          tradesReady: false,
          portfolios: (p.portfolios?.length ? p.portfolios : current.portfolios).map((port) => ({
            ...port,
            holdings: sanitizeHoldings(port.holdings || [], {
              aliases: p.symbolAliases || {},
              skips: p.symbolSkips || [],
            }),
            trades: sanitizeTrades(port.trades?.length ? port.trades : port.id === "sample" ? SAMPLE_TRADES : []),
          })),
        };
      },
    },
  ),
);

export function usePortfolio(id: string | undefined) {
  return useKosh((s) => s.portfolios.find((p) => p.id === id));
}
