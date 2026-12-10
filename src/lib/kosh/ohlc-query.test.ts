import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateOhlcQuery } from "./candle-spec.ts";

describe("ohlc query", () => {
  it("accepts a daily year and an hourly month", () => {
    assert.equal(validateOhlcQuery("^NSEI", "1y", "1d").ok, true);
    assert.equal(validateOhlcQuery("RELIANCE.NS", "1mo", "60m").ok, true);
    assert.equal(validateOhlcQuery("INR=X", "5y", "1d").ok, true);
  });

  it("rejects a missing ticker, an unknown interval, and an hourly max window", () => {
    assert.equal(validateOhlcQuery("", "1y", "1d").ok, false);
    assert.equal(validateOhlcQuery("TCS", "1y", "1s").ok, false);
    assert.equal(validateOhlcQuery("TCS", "max", "1m").ok, false);
    const bad = validateOhlcQuery("../etc", "1y", "1d");
    assert.equal(bad.ok, false);
  });
});
