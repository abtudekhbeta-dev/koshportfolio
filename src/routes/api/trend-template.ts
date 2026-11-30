import { createFileRoute } from "@tanstack/react-router";
import { isIstSession } from "@/lib/kosh/market-hours";
import { completedDaily, evaluateTrend, sanitizeTrendConfig, type TrendSide } from "@/lib/kosh/trend-template";
import { fetchOhlc } from "@/lib/kosh/yahoo.server";

export const Route = createFileRoute("/api/trend-template")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = (await request.json().catch(() => ({}))) as {
          symbols?: string[];
          bench?: string;
          side?: string;
          config?: Record<string, unknown>;
          excludeForming?: boolean;
        };
        const parsed = sanitizeTrendConfig(body.config || {});
        if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
        const config = parsed.config;
        const side: TrendSide = body.side === "bear" ? "bear" : "bull";
        const symbols = [...new Set((body.symbols || []).map((s) => String(s || "").trim()).filter(Boolean))].slice(0, 12);
        if (!symbols.length) return Response.json({ error: "Name at least one symbol." }, { status: 400 });
        const benchSymbol = String(body.bench || "^NSEI").trim() || "^NSEI";
        const excludeForming = body.excludeForming !== false;
        const now = Date.now();
        const benchPack = await fetchOhlc(benchSymbol, "2y", "1d");
        const benchBars = excludeForming ? completedDaily(benchPack.bars, now).bars : benchPack.bars;
        const rows = [];
        let cursor = 0;
        async function one(symbol: string) {
          const pack = await fetchOhlc(symbol, "2y", "1d");
          const askedNse = /\.NS$/i.test(symbol);
          const gotBo = /\.BO$/i.test(pack.symbol);
          if (askedNse && gotBo) {
            return {
              symbol,
              name: pack.name || symbol,
              exchange: "BSE",
              qualifies: false,
              checks: [],
              passed: 0,
              failed: 0,
              unknown: 0,
              note: "The NSE listing was requested. A BSE series was not used in its place.",
              missing: true,
            };
          }
          if (pack.missing || pack.bars.length < 2) {
            return {
              symbol,
              name: pack.name || symbol,
              exchange: pack.exchange || "",
              qualifies: false,
              checks: [],
              passed: 0,
              failed: 0,
              unknown: 0,
              note: pack.seriesNote || "No daily candles were returned. Nothing was filled in.",
              missing: true,
            };
          }
          const done = excludeForming ? completedDaily(pack.bars, now) : { bars: pack.bars, droppedForming: false };
          const result = evaluateTrend(symbol, done.bars, benchBars, config, side);
          return {
            ...result,
            name: pack.name || symbol,
            exchange: pack.exchange || "",
            missing: false,
            note: [done.droppedForming ? "Today's candle is still forming, so it was left out." : "", result.note, pack.seriesNote || ""].filter(Boolean).join(" "),
          };
        }
        const out = new Array<Awaited<ReturnType<typeof one>>>(symbols.length);
        async function worker() {
          while (cursor < symbols.length) {
            const idx = cursor++;
            try {
              out[idx] = await one(symbols[idx]);
            } catch (error) {
              out[idx] = {
                symbol: symbols[idx],
                name: symbols[idx],
                exchange: "",
                qualifies: false,
                checks: [],
                passed: 0,
                failed: 0,
                unknown: 0,
                note: error instanceof Error ? error.message : "The history request failed.",
                missing: true,
              };
            }
          }
        }
        await Promise.all(Array.from({ length: Math.min(4, symbols.length) }, () => worker()));
        return Response.json({
          rows: out,
          bench: benchPack.symbol || benchSymbol,
          benchMissing: benchPack.missing === true || benchBars.length < 2,
          sessionOpen: isIstSession(now),
          asOf: new Date(now).toISOString(),
          side,
        });
      },
    },
  },
});
