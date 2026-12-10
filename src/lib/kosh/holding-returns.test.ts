import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { holdingReturn } from "./holding-returns.ts";
import type { Bar } from "./types.ts";

function bars(from: string, start: number, n: number, step: number): Bar[] {
  const t0 = Date.parse(from + "T00:00:00Z") / 1000;
  const out: Bar[] = [];
  let px = start;
  for (let i = 0; i < n; i++) {
    out.push({ t: t0 + i * 86400, c: px });
    px *= 1 + step;
  }
  return out;
}

describe("holdingReturn", () => {
  it("is blank without a buy date or average", () => {
    const a = holdingReturn({ date: null, avg: 100, qty: 10, px: 120, value: 1200, unreal: 200, unrealPct: 20 });
    assert.equal(a.xirr, null);
    const b = holdingReturn({ date: "2025-01-15", avg: null, qty: 10, px: 120, value: 1200, unreal: 200, unrealPct: 20 });
    assert.equal(b.daysHeld, null);
  });

  it("counts days and beats the index when the name did more than Nifty", () => {
    const nifty = bars("2025-01-15", 182, 200, 0.0004);
    const stock = bars("2025-01-15", 100, 182, Math.pow(1.3, 1 / 181) - 1);
    const r = holdingReturn({
      date: "2025-01-15",
      avg: 100,
      qty: 10,
      px: 130,
      value: 1300,
      unreal: 300,
      unrealPct: 30,
      bars: stock,
      niftyBars: nifty,
      totalUnreal: 1000,
      asOf: Date.parse("2025-07-15T00:00:00Z"),
    });
    assert.equal(r.daysHeld, 181);
    assert.ok(r.xirr != null && r.xirr > 0);
    assert.ok(r.vsNifty != null && r.vsNifty > 0);
    assert.equal(r.contrib, 30);
  });
  it("aligns stock and benchmark to their last common session", () => {
    const stock = bars("2025-01-01", 100, 20, 0.01);
    const nifty = bars("2025-01-01", 100, 19, 0.005);
    const asOf = Date.parse("2025-01-20T00:00:00Z");
    const r = holdingReturn({
      date: "2025-01-01",
      avg: 100,
      qty: 1,
      px: stock.at(-1)!.c,
      value: stock.at(-1)!.c,
      unreal: stock.at(-1)!.c - 100,
      unrealPct: 0,
      bars: stock,
      niftyBars: nifty,
      asOf,
    });
    const commonStock = (stock[18].c / stock[0].c - 1) * 100;
    const commonNifty = (nifty[18].c / nifty[0].c - 1) * 100;
    assert.ok(Math.abs((r.vsNifty ?? 0) - (commonStock - commonNifty)) < 1e-9);
  });
  it("compares market-price return with the index over the same dates, not broker cost basis", () => {
    const stock = bars("2025-01-15", 100, 20, 0.01);
    const nifty = bars("2025-01-15", 100, 20, 0.005);
    const r = holdingReturn({
      date: "2025-01-15",
      avg: 80, // Cost-basis return is 50%, intentionally different from market return.
      qty: 10,
      px: stock.at(-1)!.c,
      value: 10 * stock.at(-1)!.c,
      unreal: 10 * (stock.at(-1)!.c - 80),
      unrealPct: 50,
      bars: stock,
      niftyBars: nifty,
      asOf: Date.parse("2025-02-04T00:00:00Z"),
    });
    const stockReturn = (stock.at(-1)!.c / stock[0].c - 1) * 100;
    const indexReturn = (nifty.at(-1)!.c / nifty[0].c - 1) * 100;
    assert.ok(Math.abs((r.vsNifty ?? 0) - (stockReturn - indexReturn)) < 1e-9);
    assert.notEqual(r.vsNifty, 50 - indexReturn);
  });

});
