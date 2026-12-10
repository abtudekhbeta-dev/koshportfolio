import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateTrend, sanitizeTrendConfig, TREND_DEFAULTS, type TrendConfig } from "./trend-template.ts";
import { marketBrief, priceHorizons } from "./market-brief.ts";
import type { OhlcBar } from "./types.ts";

function series(start: number, step: number, n: number, volume = 100_000): OhlcBar[] {
  const out: OhlcBar[] = [];
  let c = start;
  for (let i = 0; i < n; i++) {
    c = Math.max(1, c + step);
    out.push({ t: 1_700_000_000 + i * 86400, o: c - 0.2, h: c + 1, l: Math.max(0.5, c - 1), c, v: volume });
  }
  return out;
}

const cfg: TrendConfig = { ...TREND_DEFAULTS, minAvgVolume: 50_000 };

describe("trend template", () => {
  it("passes a rising series and does not call it a bear trend", () => {
    const stock = series(80, 0.35, 320);
    const bench = series(100, 0.05, 320);
    const bull = evaluateTrend("TEST", stock, bench, cfg, "bull");
    assert.equal(bull.qualifies, true);
    assert.equal(bull.unknown, 0);
    assert.equal(bull.failed, 0);
    assert.ok((bull.excessPct || 0) > 0);
    const bear = evaluateTrend("TEST", stock, bench, cfg, "bear");
    assert.equal(bear.qualifies, false);
    assert.ok(bear.failed > 0);
  });

  it("does not treat a short history as a pass", () => {
    const stock = series(100, 0.2, 80);
    const bench = series(100, 0.05, 80);
    const bull = evaluateTrend("SHORT", stock, bench, cfg, "bull");
    assert.equal(bull.qualifies, false);
    assert.ok(bull.unknown > 0);
    assert.equal(bull.checks.find((c) => c.id === "px-slow")?.passed, null);
  });

  it("fails one broken alignment without ignoring it", () => {
    const stock = series(80, 0.35, 320);
    stock[stock.length - 1] = { ...stock[stock.length - 1], c: 10, h: 11, l: 9 };
    const bench = series(100, 0.05, 320);
    const bull = evaluateTrend("BREAK", stock, bench, { ...cfg, minAvgVolume: null }, "bull");
    assert.equal(bull.qualifies, false);
    assert.equal(bull.checks.find((c) => c.id === "px-fast")?.passed, false);
  });

  it("aligns the benchmark by time when a session is missing", () => {
    const stock = series(80, 0.3, 320);
    const bench = series(100, 0.02, 320).filter((_, i) => i % 7 !== 0);
    const bull = evaluateTrend("GAP", stock, bench, { ...cfg, minAvgVolume: null }, "bull");
    assert.equal(bull.checks.find((c) => c.id === "rs")?.passed, true);
    assert.ok(bull.excessPct != null);
  });

  it("rejects a candle that was not repaired", () => {
    const stock = series(100, 0.2, 260);
    stock[10] = { ...stock[10], h: 1, l: 5, c: 3 };
    const result = evaluateTrend("BAD", stock, series(100, 0.1, 260), TREND_DEFAULTS, "bull");
    assert.equal(result.qualifies, false);
    assert.match(result.note, /not rewritten/);
    assert.equal(result.checks.length, 0);
  });

  it("refuses averages that are out of order", () => {
    const bad = sanitizeTrendConfig({ fast: 200, mid: 50, slow: 20 });
    assert.equal(bad.ok, false);
  });
});

describe("market brief", () => {
  it("states the counts and does not invent a story when they agree", () => {
    const brief = marketBrief({
      universe: "Priced names",
      advancing: 30,
      declining: 10,
      unchanged: 2,
      niftyPct: 0.4,
      bankPct: 0.1,
      strongest: { name: "Banks", pct: 1.2, n: 8 },
      weakest: { name: "IT", pct: -0.4, n: 6 },
    });
    assert.match(brief.facts, /30 up, 10 down, 2 unchanged/);
    assert.match(brief.facts, /Banks/);
    assert.match(brief.reading, /majority/);
    assert.doesNotMatch(brief.reading, /forecast|target|probability/i);
  });

  it("points out a positive index with weak participation", () => {
    const brief = marketBrief({
      universe: "Priced names",
      advancing: 10,
      declining: 40,
      unchanged: 0,
      niftyPct: 0.2,
      bankPct: 0.9,
      strongest: null,
      weakest: null,
    });
    assert.match(brief.reading, /more names in this universe are down/);
    assert.match(brief.reading, /Nifty Bank is ahead/);
  });

  it("marks a short close series as unknown against the long average", () => {
    const h = priceHorizons([10, 11, 12, 13]);
    assert.equal(h.versus20, "unknown");
    assert.equal(h.versus200, "unknown");
    assert.ok((h.sessionPct || 0) > 0);
  });
});
