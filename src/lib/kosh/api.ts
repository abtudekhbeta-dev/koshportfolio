import type { Fundamentals, HistoryPack, MacroPack, NewsItem, OhlcPack, Quote, ScreenRow, TapeRow, WikiCard } from "./types";
import type { BookBrief, FundBlock, HoldingNote, MixBlock, NoteKind, PulseBlock, QualBlock, QualityBlock, SparkBlock, StructureBlock, ChartFactsIn, PickNote } from "./ai-kinds";
import type { ScreenFilter, SkillRead } from "./screens";
import type { NiftySnap } from "./nifty-snap";

function friendlyHttp(status: number, t: string) {
  if (/<!DOCTYPE|Gateway time-out|Error code 504|cf-error/i.test(t) || status === 504 || status === 502) {
    return "The analysis took too long. Retry — a second pass is usually faster.";
  }
  const s = t.replace(/\s+/g, " ").trim().slice(0, 180);
  if (status === 429) return "Too many reads. Try again in a few minutes.";
  return s || `Request failed (${status})`;
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const t = await r.text().catch(() => "");
  if (/<!DOCTYPE|Gateway time-out|cf-error/i.test(t)) {
    throw new Error(friendlyHttp(r.status || 504, t));
  }
  if (!r.ok) {
    throw new Error(friendlyHttp(r.status, t));
  }
  try {
    return JSON.parse(t) as T;
  } catch {
    throw new Error(friendlyHttp(r.status, t));
  }
}

export async function apiTape() {
  const d = await json<{ rows: TapeRow[] }>("/api/tape");
  return d.rows || [];
}

export async function apiQuotes(symbols: string[]) {
  if (!symbols.length) return [] as Quote[];
  const d = await json<{ quotes: Quote[] }>("/api/quote?symbols=" + encodeURIComponent(symbols.join(",")));
  return d.quotes || [];
}

/** Last price and percent for a board. Not a full chart quote — no 52-week levels. */
export async function apiFastPrints(symbols: string[]) {
  if (!symbols.length) return [] as Quote[];
  const d = await json<{ quotes: Quote[] }>(
    "/api/quote?fast=1&symbols=" + encodeURIComponent(symbols.join(",")),
  );
  return d.quotes || [];
}

export async function apiHistories(symbols: string[], range = "max") {
  if (!symbols.length) return [] as HistoryPack[];
  const d = await json<{ rows: HistoryPack[]; range: string; asOf: string }>("/api/histories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbols, range }),
  });
  return d.rows || [];
}

export async function apiHistory(symbol: string, range = "max") {
  return json<HistoryPack>("/api/history?symbol=" + encodeURIComponent(symbol) + "&range=" + encodeURIComponent(range));
}

type SeasonSeries = {
  symbol: string;
  firstDay: string | null;
  lastDay: string | null;
  source: string;
  note: string;
  sessions: number;
  aiDays?: number;
  conflicts?: number;
  monthly: import("./seasonality").PeriodCell[];
  quarterly: import("./seasonality").PeriodCell[];
};

export type { SeasonSeries };

export async function apiSeasonality(symbols: string[], opts?: { benchmark?: boolean; refresh?: boolean }) {
  return json<{
    version: number;
    asOf: string;
    series: SeasonSeries[];
    benchmark: SeasonSeries | null;
    error?: string;
  }>("/api/seasonality", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbols, benchmark: Boolean(opts?.benchmark), refresh: Boolean(opts?.refresh) }),
  });
}

/** One request stays small. The desk waits for every chunk so holdings are not silently dropped. */
export async function apiSeasonalityAll(symbols: string[], opts?: { benchmark?: boolean; refresh?: boolean }) {
  const unique = [...new Set(symbols.map((s) => s.trim()).filter(Boolean))];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += 12) chunks.push(unique.slice(i, i + 12));
  if (!chunks.length) return apiSeasonality([], opts);
  let version = 1;
  let asOf = "";
  const series: SeasonSeries[] = [];
  let benchmark: SeasonSeries | null = null;
  for (let i = 0; i < chunks.length; i++) {
    const part = await apiSeasonality(chunks[i], {
      benchmark: Boolean(opts?.benchmark) && i === 0,
      refresh: Boolean(opts?.refresh),
    });
    version = part.version;
    asOf = part.asOf || asOf;
    if (part.series?.length) series.push(...part.series);
    if (part.benchmark) benchmark = part.benchmark;
  }
  return { version, asOf, series, benchmark };
}

export async function apiSeasonalityRecover(body: {
  symbol: string;
  year: number;
  month: number;
  value: number;
  sourceUrl: string;
  sourceName: string;
  evidence: string;
  methodology?: string;
}) {
  return json<{ ok: boolean; reason: string }>("/api/seasonality", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recover: body }),
  });
}

export async function apiSearch(q: string) {
  const d = await json<{ quotes: { symbol: string; name: string; exch: string }[] }>(
    "/api/search?q=" + encodeURIComponent(q),
  );
  return d.quotes || [];
}

export async function apiCloseOn(symbol: string, day: string) {
  return json<{ day: string; price: number; name?: string }>(
    "/api/close?symbol=" + encodeURIComponent(symbol) + "&day=" + encodeURIComponent(day),
  );
}

export async function apiTrendTemplate(body: {
  symbols: string[];
  bench?: string;
  side?: "bull" | "bear";
  config?: Record<string, unknown>;
  excludeForming?: boolean;
}) {
  return json<{
    rows: Array<Record<string, unknown>>;
    bench: string;
    benchMissing: boolean;
    sessionOpen: boolean;
    asOf: string;
    side: "bull" | "bear";
  }>("/api/trend-template", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function apiOhlc(symbol: string, range = "1y", interval = "1d") {
  return json<OhlcPack>(
    "/api/ohlc?symbol=" +
      encodeURIComponent(symbol) +
      "&range=" +
      encodeURIComponent(range) +
      "&interval=" +
      encodeURIComponent(interval),
  );
}

export async function apiNews(symbol: string, name?: string) {
  const d = await json<{ items: NewsItem[] }>(
    "/api/news?symbol=" + encodeURIComponent(symbol) + (name ? "&name=" + encodeURIComponent(name) : ""),
  );
  return d.items || [];
}

export async function apiWiki(name: string) {
  const d = await json<{ card: WikiCard | null }>("/api/wiki?name=" + encodeURIComponent(name));
  return d.card;
}

export async function apiScreener() {
  const d = await json<{ rows: ScreenRow[]; asOf: string; nifty?: NiftySnap | null }>("/api/screener");
  return d;
}

export async function apiScreenerDeep() {
  const d = await json<{ rows: ScreenRow[]; asOf: string; nifty?: NiftySnap | null }>("/api/screener?depth=full");
  return d;
}

export async function apiScreenerAdd(add: string[]) {
  const qs = add.length ? "?add=" + encodeURIComponent(add.join(",")) : "";
  const d = await json<{ rows: ScreenRow[]; asOf: string }>("/api/screener" + qs);
  return d;
}

export async function apiScreenerOne(symbol: string) {
  const d = await apiScreenerAdd([symbol]);
  const bare = symbol.replace(/\.(NS|BO)$/i, "").toUpperCase();
  return (d.rows || []).find((r) => r.symbol.toUpperCase() === bare) || null;
}

export async function apiSkillBoard() {
  return json<{
    status: "idle" | "running" | "done" | "error";
    total: number;
    done: number;
    error: string;
    reads: SkillRead[];
  }>("/api/skill-board");
}

export async function apiSkillKick() {
  return json<{
    status: "idle" | "running" | "done" | "error";
    total: number;
    done: number;
    error: string;
    reads: SkillRead[];
  }>("/api/skill-board", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kick: true }),
  });
}

export async function apiSkillPut(read: SkillRead) {
  return json<{
    status: string;
    total: number;
    done: number;
    error: string;
    reads: SkillRead[];
  }>("/api/skill-board", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(read),
  });
}

export async function apiFundamentals(symbol: string, deep = false) {
  const d = await json<{ fund: Fundamentals | null; sources?: string[] }>(
    "/api/fundamentals?symbol=" + encodeURIComponent(symbol) + (deep ? "&deep=1" : ""),
  );
  return d.fund;
}

export async function apiEnrich(symbols: string[]) {
  if (!symbols.length) return { funds: {} as Record<string, Fundamentals>, sources: {} as Record<string, string[]> };
  const first = await json<{
    jobId?: string;
    status?: string;
    funds?: Record<string, Fundamentals>;
    sources?: Record<string, string[]>;
    done?: number;
    total?: number;
    failed?: string[];
    error?: string;
  }>("/api/enrich", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbols }),
  });
  if (first.error && !first.funds) throw new Error(first.error);
  if (!first.jobId) {
    return { funds: first.funds || {}, sources: first.sources || {} };
  }
  let cur = first;
  for (let i = 0; i < 48 && cur.status !== "complete" && cur.status !== "failed"; i++) {
    cur = await json<typeof first>("/api/enrich?job=" + encodeURIComponent(first.jobId));
    if (cur.error && !cur.jobId) throw new Error(cur.error);
  }
  if (cur.status !== "complete" && cur.status !== "failed") {
    throw new Error("Verification is still running. Open the stock again in a moment.");
  }
  return { funds: cur.funds || {}, sources: cur.sources || {} };
}

export function researchPayload(symbol: string, missing: string[]) {
  return { research: { symbol, missing: [...missing] } };
}

export async function apiResearch(symbol: string, missing: string[]) {
  return json<{
    ok: boolean;
    error?: string;
    symbol?: string;
    items?: {
      metric: string;
      status: "researched" | "not_found" | "inputs_only" | "conflicting";
      value: number | null;
      unit: string;
      period: string | null;
      sourceName: string;
      sourceUrl: string;
      evidence: string;
      methodology: string;
      inputs: { name: string; value: number; unit: string }[];
    }[];
  }>("/api/enrich", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(researchPayload(symbol, missing)),
  });
}

export async function apiMarketRows(symbols: string[]) {
  return json<{ rows?: ScreenRow[]; error?: string }>("/api/enrich", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ market: symbols }),
  });
}

export async function apiCommitFund(symbol: string, fund: Fundamentals) {
  return json<{ ok: boolean; error?: string; fund?: Fundamentals }>("/api/enrich", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ commit: { symbol, fund } }),
  });
}

export async function apiMacro() {
  return json<MacroPack>("/api/macro");
}

export async function apiResults(fresh = false) {
  return json<import("./results-calendar").ResultsPack>(fresh ? "/api/results?fresh=1" : "/api/results");
}

export type NoteResult =
  | {
      ok: true;
      text: string;
      cached: boolean;
      quality?: string;
      spark?: string;
      qualityBlock?: QualityBlock | null;
      sparkBlock?: SparkBlock | null;
      pulseBlock?: PulseBlock | null;
      mixBlock?: MixBlock | null;
      fundBlock?: FundBlock | null;
      qualBlock?: QualBlock | null;
      structureBlock?: StructureBlock | null;
      pickNotes?: PickNote[];
      notes?: HoldingNote[];
    }
  | { ok: false; error: string; skillStatus?: string };

export async function apiNote(body: {
  symbol?: string;
  kind: NoteKind;
  question?: string;
  book?: BookBrief;
  chart?: ChartFactsIn;
  prior?: { fund?: string; qual?: string };
  fresh?: number;
}) {
  return json<NoteResult>("/api/note", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(body),
  });
}

export async function apiScreenBuild(body: { prompt: string; image?: string }) {
  return json<
    | { ok: true; filter: ScreenFilter; cached: boolean }
    | { ok: false; error: string; unsupported?: { metric: string; closest: string } }
  >("/api/screen-build", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(body),
  });
}
