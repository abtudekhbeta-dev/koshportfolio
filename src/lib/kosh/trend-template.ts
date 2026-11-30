/** Kosh trend template.
 *  A long-trend checklist on completed daily candles. It is not Scan the Charts
 *  and it is not an IBD relative-strength rank.
 *
 *  Bullish, all of these must pass:
 *  - close above the fast, mid, and slow simple averages
 *  - fast average above the mid average, and mid above the slow average
 *  - slow average higher than it was `slopeBars` sessions earlier
 *  - close at least `minLiftFromLowPct` above the low of the last `yearBars` sessions
 *  - close no more than `maxOffHighPct` below the high of those sessions
 *  - stock's return over `rsSessions` minus the benchmark's return over the same
 *    dates is at least `minExcessPct` percentage points
 *  - if a volume floor is set, the 20-session average share volume meets it
 *
 *  Bearish mirrors the averages and the slope, asks for the close to be at least
 *  `maxOffHighPct` below that high, and within `minLiftFromLowPct` of that low.
 *  Excess return must be no higher than the negative of `minExcessPct`.
 *
 *  Averages and the year high/low use the candles passed in. They do not read
 *  a bar after the evaluation date. A missing input is "unknown", never a pass.
 */

import type { OhlcBar } from "./types.ts";
import { sma } from "./ohlc.ts";
import { isIstSession } from "./market-hours.ts";

export type TrendSide = "bull" | "bear";

export type TrendConfig = {
  fast: number;
  mid: number;
  slow: number;
  slopeBars: number;
  yearBars: number;
  maxOffHighPct: number;
  minLiftFromLowPct: number;
  rsSessions: number;
  minExcessPct: number;
  minAvgVolume: number | null;
};

export const TREND_DEFAULTS: TrendConfig = {
  fast: 50,
  mid: 150,
  slow: 200,
  slopeBars: 21,
  yearBars: 252,
  maxOffHighPct: 25,
  minLiftFromLowPct: 30,
  rsSessions: 63,
  minExcessPct: 0,
  minAvgVolume: null,
};

export type TrendCheck = {
  id: string;
  label: string;
  passed: boolean | null;
  detail: string;
};

export type TrendResult = {
  symbol: string;
  side: TrendSide;
  price: number | null;
  dayPct: number | null;
  weekPct: number | null;
  monthPct: number | null;
  offHigh: number | null;
  offLow: number | null;
  maFast: number | null;
  maMid: number | null;
  maSlow: number | null;
  excessPct: number | null;
  passed: number;
  failed: number;
  unknown: number;
  qualifies: boolean;
  checks: TrendCheck[];
  asOf: number | null;
  bars: number;
  note: string;
};

const IST = 19800;

function istDay(ms: number): string {
  return new Date(ms + IST * 1000).toISOString().slice(0, 10);
}

function barMs(t: number): number {
  return t > 1e12 ? t : t * 1000;
}

/** During the IST cash session, today's daily bar is still forming. Drop it. */
export function completedDaily(bars: OhlcBar[], now = Date.now()): { bars: OhlcBar[]; droppedForming: boolean } {
  if (!bars.length || !isIstSession(now)) return { bars, droppedForming: false };
  const last = bars[bars.length - 1];
  if (istDay(barMs(last.t)) !== istDay(now)) return { bars, droppedForming: false };
  return { bars: bars.slice(0, -1), droppedForming: true };
}

export function sanitizeTrendConfig(raw: Partial<TrendConfig> | null | undefined): { ok: true; config: TrendConfig } | { ok: false; error: string } {
  const n = (value: unknown, fallback: number, min: number, max: number) => {
    const x = Number(value);
    if (!Number.isFinite(x)) return fallback;
    return Math.round(Math.min(max, Math.max(min, x)));
  };
  const config: TrendConfig = {
    fast: n(raw?.fast, TREND_DEFAULTS.fast, 2, 400),
    mid: n(raw?.mid, TREND_DEFAULTS.mid, 2, 400),
    slow: n(raw?.slow, TREND_DEFAULTS.slow, 2, 400),
    slopeBars: n(raw?.slopeBars, TREND_DEFAULTS.slopeBars, 5, 120),
    yearBars: n(raw?.yearBars, TREND_DEFAULTS.yearBars, 60, 280),
    maxOffHighPct: n(raw?.maxOffHighPct, TREND_DEFAULTS.maxOffHighPct, 1, 90),
    minLiftFromLowPct: n(raw?.minLiftFromLowPct, TREND_DEFAULTS.minLiftFromLowPct, 1, 200),
    rsSessions: n(raw?.rsSessions, TREND_DEFAULTS.rsSessions, 5, 252),
    minExcessPct: n(raw?.minExcessPct, TREND_DEFAULTS.minExcessPct, -100, 100),
    minAvgVolume: raw?.minAvgVolume == null || raw.minAvgVolume === ("" as unknown) ? null : n(raw.minAvgVolume, 0, 0, 1_000_000_000),
  };
  if (!(config.fast < config.mid && config.mid < config.slow)) {
    return { ok: false, error: "The fast average has to be shorter than the mid average, and the mid shorter than the slow average." };
  }
  return { ok: true, config };
}

function pct(now: number, then: number): number | null {
  if (!(now > 0) || !(then > 0)) return null;
  return (now / then - 1) * 100;
}

function closeAtOrBefore(bars: OhlcBar[], t: number): number | null {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].t <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans >= 0 ? bars[ans].c : null;
}

function prepare(bars: OhlcBar[]): { bars: OhlcBar[]; note: string } | { error: string } {
  const sorted = [...bars].filter((b) => b && Number.isFinite(b.t) && b.c > 0).sort((a, b) => a.t - b.t);
  const out: OhlcBar[] = [];
  let dupes = 0;
  for (const bar of sorted) {
    if (bar.h < bar.l || bar.c > bar.h * 1.002 || bar.c < bar.l * 0.998) {
      return { error: "A candle has a high below its low, or a close outside that range. It was not rewritten." };
    }
    const prev = out[out.length - 1];
    if (prev && prev.t === bar.t) {
      dupes += 1;
      out[out.length - 1] = bar;
    } else out.push(bar);
  }
  return { bars: out, note: dupes ? `${dupes} duplicate session${dupes === 1 ? "" : "s"} kept the later print.` : "" };
}

function empty(symbol: string, side: TrendSide, note: string, bars = 0): TrendResult {
  return {
    symbol,
    side,
    price: null,
    dayPct: null,
    weekPct: null,
    monthPct: null,
    offHigh: null,
    offLow: null,
    maFast: null,
    maMid: null,
    maSlow: null,
    excessPct: null,
    passed: 0,
    failed: 0,
    unknown: 0,
    qualifies: false,
    checks: [],
    asOf: null,
    bars,
    note,
  };
}

function check(id: string, label: string, passed: boolean | null, detail: string): TrendCheck {
  return { id, label, passed, detail };
}

export function evaluateTrend(symbol: string, stockIn: OhlcBar[], benchIn: OhlcBar[], config: TrendConfig, side: TrendSide): TrendResult {
  const stockPrep = prepare(stockIn);
  if ("error" in stockPrep) return empty(symbol, side, stockPrep.error);
  const benchPrep = prepare(benchIn);
  if ("error" in benchPrep) return empty(symbol, side, `Benchmark: ${benchPrep.error}`);
  const stock = stockPrep.bars;
  const bench = benchPrep.bars;
  const i = stock.length - 1;
  if (i < 1) return empty(symbol, side, "Not enough daily candles to judge a trend.", stock.length);
  const closes = stock.map((b) => b.c);
  const fast = sma(closes, config.fast);
  const mid = sma(closes, config.mid);
  const slow = sma(closes, config.slow);
  const price = closes[i];
  const maFast = fast[i];
  const maMid = mid[i];
  const maSlow = slow[i];
  const slowThen = i >= config.slopeBars ? slow[i - config.slopeBars] : null;
  const year = stock.slice(Math.max(0, stock.length - config.yearBars));
  const yearReady = year.length >= config.yearBars;
  const hi = yearReady ? Math.max(...year.map((b) => b.h)) : null;
  const lo = yearReady ? Math.min(...year.map((b) => b.l)) : null;
  const offHigh = hi != null ? pct(price, hi) : null;
  const offLow = lo != null ? pct(price, lo) : null;
  const dayPct = pct(price, closes[i - 1]);
  const weekPct = i >= 5 ? pct(price, closes[i - 5]) : null;
  const monthPct = i >= 21 ? pct(price, closes[i - 21]) : null;

  let excessPct: number | null = null;
  if (i >= config.rsSessions) {
    const then = stock[i - config.rsSessions];
    const benchNow = closeAtOrBefore(bench, stock[i].t);
    const benchThen = closeAtOrBefore(bench, then.t);
    const stockRet = pct(price, then.c);
    const benchRet = benchNow != null && benchThen != null ? pct(benchNow, benchThen) : null;
    if (stockRet != null && benchRet != null) excessPct = stockRet - benchRet;
  }

  const bull = side === "bull";
  const checks: TrendCheck[] = [];
  const above = (name: string, ma: number | null, id: string) => {
    if (ma == null) checks.push(check(id, `Price ${bull ? "above" : "below"} ${name}`, null, "Not enough sessions for this average."));
    else {
      const ok = bull ? price > ma : price < ma;
      checks.push(check(id, `Price ${bull ? "above" : "below"} ${name}`, ok, `Close ${price.toFixed(2)} versus ${ma.toFixed(2)}.`));
    }
  };
  above(`${config.fast}-session average`, maFast, "px-fast");
  above(`${config.mid}-session average`, maMid, "px-mid");
  above(`${config.slow}-session average`, maSlow, "px-slow");

  if (maFast == null || maMid == null) checks.push(check("stack-fast", `${config.fast} average ${bull ? "above" : "below"} ${config.mid}`, null, "Not enough sessions."));
  else {
    const ok = bull ? maFast > maMid : maFast < maMid;
    checks.push(check("stack-fast", `${config.fast} average ${bull ? "above" : "below"} ${config.mid}`, ok, `${maFast.toFixed(2)} versus ${maMid.toFixed(2)}.`));
  }
  if (maMid == null || maSlow == null) checks.push(check("stack-slow", `${config.mid} average ${bull ? "above" : "below"} ${config.slow}`, null, "Not enough sessions."));
  else {
    const ok = bull ? maMid > maSlow : maMid < maSlow;
    checks.push(check("stack-slow", `${config.mid} average ${bull ? "above" : "below"} ${config.slow}`, ok, `${maMid.toFixed(2)} versus ${maSlow.toFixed(2)}.`));
  }
  if (maSlow == null || slowThen == null) checks.push(check("slope", `${config.slow} average ${bull ? "rising" : "falling"}`, null, `Needs ${config.slopeBars} earlier sessions of that average.`));
  else {
    const ok = bull ? maSlow > slowThen : maSlow < slowThen;
    checks.push(check("slope", `${config.slow} average ${bull ? "rising" : "falling"} over ${config.slopeBars} sessions`, ok, `${maSlow.toFixed(2)} versus ${slowThen.toFixed(2)} ${config.slopeBars} sessions earlier.`));
  }
  if (offHigh == null) checks.push(check("off-high", "Distance from the year high", null, `Needs ${config.yearBars} sessions.`));
  else if (bull) {
    checks.push(check("off-high", `Within ${config.maxOffHighPct}% of the ${config.yearBars}-session high`, offHigh >= -config.maxOffHighPct, `${offHigh.toFixed(1)}% from that high.`));
  } else {
    checks.push(check("off-high", `At least ${config.maxOffHighPct}% below the ${config.yearBars}-session high`, offHigh <= -config.maxOffHighPct, `${offHigh.toFixed(1)}% from that high.`));
  }
  if (offLow == null) checks.push(check("off-low", "Distance from the year low", null, `Needs ${config.yearBars} sessions.`));
  else if (bull) {
    checks.push(check("off-low", `At least ${config.minLiftFromLowPct}% above the ${config.yearBars}-session low`, offLow >= config.minLiftFromLowPct, `${offLow.toFixed(1)}% above that low.`));
  } else {
    checks.push(check("off-low", `Within ${config.minLiftFromLowPct}% of the ${config.yearBars}-session low`, offLow <= config.minLiftFromLowPct, `${offLow.toFixed(1)}% above that low.`));
  }
  if (excessPct == null) checks.push(check("rs", "Return versus the benchmark", null, "The stock or the benchmark does not cover this window."));
  else if (bull) {
    checks.push(check("rs", `Excess return at least ${config.minExcessPct} points over ${config.rsSessions} sessions`, excessPct >= config.minExcessPct, `${excessPct.toFixed(1)} points versus the benchmark.`));
  } else {
    checks.push(check("rs", `Excess return no higher than ${-config.minExcessPct} points over ${config.rsSessions} sessions`, excessPct <= -config.minExcessPct, `${excessPct.toFixed(1)} points versus the benchmark.`));
  }
  if (config.minAvgVolume != null) {
    const window = stock.slice(-20);
    const vols = window.map((b) => b.v);
    if (window.length < 20 || vols.every((v) => !(v > 0))) {
      checks.push(check("volume", "Average volume", null, "These candles did not include usable volume, so the floor was not treated as met."));
    } else {
      const avg = vols.reduce((a, b) => a + b, 0) / vols.length;
      checks.push(check("volume", `20-session average volume at least ${config.minAvgVolume.toLocaleString("en-IN")}`, avg >= config.minAvgVolume, `Average ${Math.round(avg).toLocaleString("en-IN")} shares. Volume is not split-adjusted.`));
    }
  }

  const passed = checks.filter((c) => c.passed === true).length;
  const failed = checks.filter((c) => c.passed === false).length;
  const unknown = checks.filter((c) => c.passed == null).length;
  const notes = [stockPrep.note, benchPrep.note].filter(Boolean);
  return {
    symbol,
    side,
    price,
    dayPct,
    weekPct,
    monthPct,
    offHigh,
    offLow,
    maFast,
    maMid,
    maSlow,
    excessPct,
    passed,
    failed,
    unknown,
    qualifies: failed === 0 && unknown === 0 && passed === checks.length && checks.length > 0,
    checks,
    asOf: stock[i].t,
    bars: stock.length,
    note: notes.join(" "),
  };
}
