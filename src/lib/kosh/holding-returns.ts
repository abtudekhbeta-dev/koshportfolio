/** Per-holding returns from buy date + average cost. Blank if either is missing. */

import { bookXirr } from "./xirr.ts";
import type { Bar } from "./types.ts";

export type HoldingReturn = {
  daysHeld: number | null;
  xirr: number | null;
  vsNifty: number | null;
  vsSector: number | null;
  contrib: number | null;
};

const IST = 19800;

function dayOf(unixSec: number): string {
  return new Date((unixSec + IST) * 1000).toISOString().slice(0, 10);
}

function matchedReturns(
  stockBars: Bar[] | undefined,
  benchmarkBars: Bar[] | undefined,
  fromDay: string,
  toDay: string,
): { stock: number; benchmark: number } | null {
  const closes = (bars: Bar[] | undefined) => {
    const map = new Map<string, number>();
    for (const bar of bars || []) {
      if (!bar || !(bar.c > 0) || !Number.isFinite(bar.c)) continue;
      const day = dayOf(bar.t);
      if (day < fromDay || day > toDay) continue;
      map.set(day, bar.c);
    }
    return map;
  };
  const stock = closes(stockBars);
  const benchmark = closes(benchmarkBars);
  const dates = [...stock.keys()].filter((day) => benchmark.has(day)).sort();
  if (dates.length < 2) return null;
  const first = dates[0];
  const last = dates[dates.length - 1];
  if (Date.parse(last) - Date.parse(first) < 2 * 86400000) return null;
  const stockStart = stock.get(first);
  const stockEnd = stock.get(last);
  const benchmarkStart = benchmark.get(first);
  const benchmarkEnd = benchmark.get(last);
  if (!stockStart || !stockEnd || !benchmarkStart || !benchmarkEnd) return null;
  return {
    stock: (stockEnd / stockStart - 1) * 100,
    benchmark: (benchmarkEnd / benchmarkStart - 1) * 100,
  };
}

export function holdingReturn(input: {
  date: string | null | undefined;
  boughtAt?: string | null;
  avg: number | null | undefined;
  qty: number;
  px: number;
  value: number;
  unreal: number | null;
  unrealPct: number | null;
  bars?: Bar[];
  niftyBars?: Bar[];
  sectorBars?: Bar[];
  totalUnreal?: number;
  asOf?: number;
  lots?: { qty: number; avg: number; date: string | null; boughtAt?: string | null }[];
}): HoldingReturn {
  const empty: HoldingReturn = { daysHeld: null, xirr: null, vsNifty: null, vsSector: null, contrib: null };
  const earliest =
    (input.lots || [])
      .map((l) => String(l.date || l.boughtAt || "").slice(0, 10))
      .filter(Boolean)
      .sort()[0] || String(input.date || input.boughtAt || "").slice(0, 10);
  if (!earliest || !input.avg || !(input.avg > 0) || !(input.qty > 0)) return empty;
  const t = Date.parse(earliest + (earliest.length === 10 ? "T00:00:00.000Z" : ""));
  if (!Number.isFinite(t)) return empty;
  const asOf = input.asOf || Date.now();
  const daysHeld = Math.max(0, Math.round((asOf - t) / 86400000));
  const x = bookXirr(
    [
      {
        date: earliest,
        boughtAt: input.boughtAt || earliest,
        qty: input.qty,
        avg: input.avg,
        px: input.px,
        value: input.value,
        lots: input.lots,
      },
    ],
    true,
    asOf,
  );
  // Compare price returns over the same observation window. Unrealized P&L % can
  // use broker cost basis (including fees/lot weighting), so it is not a valid
  // substitute for a buy-date-to-current market return.
  const asOfDay = dayOf(asOf / 1000);
  const nifty = matchedReturns(input.bars, input.niftyBars, earliest, asOfDay);
  const sector = matchedReturns(input.bars, input.sectorBars, earliest, asOfDay);
  const total = input.totalUnreal;
  return {
    daysHeld,
    xirr: x.xirr,
    vsNifty: nifty ? nifty.stock - nifty.benchmark : null,
    vsSector: sector ? sector.stock - sector.benchmark : null,
    contrib:
      total != null && Number.isFinite(total) && Math.abs(total) > 1e-6 && input.unreal != null
        ? (input.unreal / total) * 100
        : null,
  };
}
