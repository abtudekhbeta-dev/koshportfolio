import { useQueries } from "@tanstack/react-query";
import { apiOhlc } from "@/lib/kosh/api";
import { fmtPct, fmtPx } from "@/lib/kosh/engine";
import { priceHorizons, type HorizonState } from "@/lib/kosh/market-brief";
import { cn } from "@/lib/utils";

const ROWS = [
  { symbol: "^NSEI", label: "Nifty 50" },
  { symbol: "^NSEBANK", label: "Nifty Bank" },
  { symbol: "^NSMIDCP", label: "Nifty Midcap" },
  { symbol: "^INDIAVIX", label: "India VIX" },
] as const;

function word(state: HorizonState): string {
  if (state === "above") return "Above";
  if (state === "below") return "Below";
  if (state === "flat") return "Flat";
  return "—";
}

export function IndexStructure() {
  const queries = useQueries({
    queries: ROWS.map((row) => ({
      queryKey: ["index-horizon", row.symbol],
      queryFn: () => apiOhlc(row.symbol, "2y", "1d"),
      staleTime: 10 * 60_000,
    })),
  });
  return (
    <section className="rounded-lg bg-surface p-4 shadow-[var(--shadow-border)]">
      <h2 className="text-[12px] font-semibold tracking-[0.08em] text-muted uppercase">Index structure</h2>
      <p className="mt-1 text-[12px] text-subtle">
        Last daily close versus its own 20, 50 and 200-session averages. This is not a forecast, and India VIX is a volatility index, not a price trend.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-[12px]">
          <thead>
            <tr className="text-[10px] tracking-[0.06em] text-subtle uppercase">
              <th className="py-1 font-medium">Index</th>
              <th className="py-1 text-right font-medium">Last</th>
              <th className="py-1 text-right font-medium">Session</th>
              <th className="py-1 text-right font-medium">20</th>
              <th className="py-1 text-right font-medium">50</th>
              <th className="py-1 text-right font-medium">200</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row, index) => {
              const q = queries[index];
              const bars = q.data?.bars || [];
              const horizons = priceHorizons(bars.map((bar) => bar.c));
              const session = horizons.sessionPct;
              return (
                <tr key={row.symbol} className="border-t border-border/70">
                  <td className="py-1.5">
                    {row.label}
                    {q.isError ? <span className="ml-2 text-down">unavailable</span> : null}
                    {q.data?.seriesNote ? <span className="ml-2 text-subtle">{q.data.seriesNote}</span> : null}
                  </td>
                  <td className="py-1.5 text-right font-mono tabular">{horizons.last != null ? fmtPx(horizons.last) : "—"}</td>
                  <td className={cn("py-1.5 text-right font-mono tabular", (session || 0) >= 0 ? "text-up" : "text-down")}>{session == null ? "—" : fmtPct(session)}</td>
                  <td className="py-1.5 text-right">{word(horizons.versus20)}</td>
                  <td className="py-1.5 text-right">{word(horizons.versus50)}</td>
                  <td className="py-1.5 text-right">{word(horizons.versus200)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
