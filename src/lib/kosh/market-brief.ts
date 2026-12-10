/** Readings built only from numbers the caller already has. Not a forecast. */

import { sma } from "./ohlc.ts";

export type BriefInput = {
  universe: string;
  advancing: number;
  declining: number;
  unchanged: number;
  niftyPct: number | null;
  bankPct: number | null;
  strongest: { name: string; pct: number; n: number } | null;
  weakest: { name: string; pct: number; n: number } | null;
};

function pct(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "unavailable";
  const body = Math.abs(n).toFixed(2);
  if (n > 0) return `+${body}%`;
  if (n < 0) return `-${body}%`;
  return "0.00%";
}

export function marketBrief(input: BriefInput): { facts: string; reading: string } {
  const named = input.advancing + input.declining + input.unchanged;
  const facts = [
    named
      ? `${input.universe}: ${input.advancing} up, ${input.declining} down, ${input.unchanged} unchanged.`
      : `${input.universe}: no priced names yet.`,
    `Nifty 50 session change ${pct(input.niftyPct)}. Nifty Bank session change ${pct(input.bankPct)}.`,
    input.strongest && input.weakest
      ? `Strongest sector average on this list is ${input.strongest.name} (${pct(input.strongest.pct)}, ${input.strongest.n} names). Weakest is ${input.weakest.name} (${pct(input.weakest.pct)}, ${input.weakest.n} names).`
      : "Sector averages are not available yet.",
  ].join(" ");

  const bits: string[] = [];
  if (input.niftyPct != null && named > 0) {
    if (input.niftyPct >= 0 && input.declining > input.advancing) {
      bits.push("The benchmark is not down, but more names in this universe are down than up.");
    } else if (input.niftyPct < 0 && input.advancing > input.declining) {
      bits.push("The benchmark is down, but more names in this universe are up than down.");
    } else if (input.advancing > input.declining && input.niftyPct >= 0) {
      bits.push("The benchmark and the majority of priced names in this universe are up on the session.");
    } else if (input.declining > input.advancing && input.niftyPct < 0) {
      bits.push("The benchmark and the majority of priced names in this universe are down on the session.");
    }
  }
  if (input.bankPct != null && input.niftyPct != null && input.bankPct - input.niftyPct >= 0.4) {
    bits.push("Nifty Bank is ahead of Nifty 50 on this session.");
  } else if (input.bankPct != null && input.niftyPct != null && input.niftyPct - input.bankPct >= 0.4) {
    bits.push("Nifty 50 is ahead of Nifty Bank on this session.");
  }
  return {
    facts,
    reading: bits.length ? bits.join(" ") : "There is not enough contrast in these figures for a reading.",
  };
}

export type HorizonState = "above" | "below" | "flat" | "unknown";

export function priceHorizons(closes: number[]): {
  last: number | null;
  sessionPct: number | null;
  versus20: HorizonState;
  versus50: HorizonState;
  versus200: HorizonState;
} {
  const last = closes.length ? closes[closes.length - 1] : null;
  const sessionPct = closes.length >= 2 && closes[closes.length - 2] > 0 && last != null ? (last / closes[closes.length - 2] - 1) * 100 : null;
  const versus = (n: number): HorizonState => {
    if (last == null) return "unknown";
    const line = sma(closes, n);
    const ma = line[line.length - 1];
    if (ma == null) return "unknown";
    const gap = (last / ma - 1) * 100;
    if (Math.abs(gap) < 0.05) return "flat";
    return gap > 0 ? "above" : "below";
  };
  return { last, sessionPct, versus20: versus(20), versus50: versus(50), versus200: versus(200) };
}
