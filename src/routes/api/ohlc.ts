import { createFileRoute } from "@tanstack/react-router";
import { validateOhlcQuery } from "@/lib/kosh/candle-spec";
import { fetchOhlc } from "@/lib/kosh/yahoo.server";

export const Route = createFileRoute("/api/ohlc")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const query = validateOhlcQuery(
          String(url.searchParams.get("symbol") || ""),
          String(url.searchParams.get("range") || "1y"),
          String(url.searchParams.get("interval") || "1d"),
        );
        if (!query.ok) return Response.json({ error: query.error }, { status: 400 });
        const pack = await fetchOhlc(query.symbol, query.range, query.interval);
        return Response.json(pack);
      },
    },
  },
});