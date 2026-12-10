import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { apiTrendTemplate } from "@/lib/kosh/api";
import { terminalSearch } from "@/lib/kosh/instrument-nav";
import { fmtPct, fmtPx } from "@/lib/kosh/engine";
import { NIFTY50 } from "@/lib/kosh/universe";
import {
  TREND_DEFAULTS,
  sanitizeTrendConfig,
  type TrendCheck,
  type TrendConfig,
  type TrendSide,
} from "@/lib/kosh/trend-template";
import { useKosh } from "@/lib/store";
import { cn } from "@/lib/utils";

type Row = {
  symbol: string;
  name?: string;
  exchange?: string;
  price?: number | null;
  dayPct?: number | null;
  weekPct?: number | null;
  monthPct?: number | null;
  offHigh?: number | null;
  offLow?: number | null;
  maFast?: number | null;
  maMid?: number | null;
  maSlow?: number | null;
  excessPct?: number | null;
  passed?: number;
  failed?: number;
  unknown?: number;
  qualifies?: boolean;
  checks?: TrendCheck[];
  asOf?: number | null;
  bars?: number;
  note?: string;
  missing?: boolean;
};

type Setup = { name: string; side: TrendSide; config: TrendConfig; at: string };
const SETUP_KEY = "kosh-trend-setups-v1";

function loadSetups(): Setup[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(SETUP_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((row) => row && typeof row.name === "string") : [];
  } catch {
    return [];
  }
}

function yahooSymbol(symbol: string): string {
  const raw = symbol.trim();
  if (!raw || raw.startsWith("^") || /\.(NS|BO)$/i.test(raw)) return raw;
  return `${raw}.NS`;
}

function num(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function signed(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return fmtPct(value);
}

const COLS = [
  ["symbol", "Symbol"],
  ["name", "Name"],
  ["exchange", "Exchange"],
  ["price", "Last"],
  ["dayPct", "Day"],
  ["weekPct", "Week"],
  ["monthPct", "Month"],
  ["offHigh", "From high"],
  ["offLow", "From low"],
  ["maFast", "50"],
  ["maMid", "150"],
  ["maSlow", "200"],
  ["excessPct", "Vs Nifty"],
  ["passed", "Passed"],
] as const;

type Col = (typeof COLS)[number][0];

export function TrendDesk() {
  const watch = useKosh((s) => s.watch);
  const ports = useKosh((s) => s.portfolios);
  const [side, setSide] = useState<TrendSide>("bull");
  const [universe, setUniverse] = useState<"nifty" | "watch" | "book">("nifty");
  const [config, setConfig] = useState<TrendConfig>(TREND_DEFAULTS);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [sort, setSort] = useState<{ key: Col; dir: "asc" | "desc" }>({ key: "passed", dir: "desc" });
  const [onlyPass, setOnlyPass] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [stamp, setStamp] = useState("");
  const [setups, setSetups] = useState<Setup[]>(() => loadSetups());
  const [setupName, setSetupName] = useState("Trend template");

  const universeSymbols = useMemo(() => {
    if (universe === "watch") return [...new Set(watch.map(yahooSymbol))].slice(0, 50);
    if (universe === "book") {
      return [...new Set(ports.flatMap((p) => p.holdings.map((h) => yahooSymbol(h.symbol))))].slice(0, 50);
    }
    return NIFTY50.map((row) => yahooSymbol(row.symbol));
  }, [universe, watch, ports]);

  const shown = useMemo(() => {
    const needle = query.trim().toUpperCase();
    const filtered = rows.filter((row) => {
      if (onlyPass && !row.qualifies) return false;
      if (!needle) return true;
      return row.symbol.toUpperCase().includes(needle) || (row.name || "").toUpperCase().includes(needle);
    });
    const dir = sort.dir === "asc" ? 1 : -1;
    return filtered.slice().sort((a, b) => {
      const av = a[sort.key];
      const bv = b[sort.key];
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av ?? "").localeCompare(String(bv ?? "")) * dir;
    });
  }, [rows, onlyPass, query, sort]);

  const open = shown[Math.min(selected, Math.max(0, shown.length - 1))] || null;

  async function run() {
    const parsed = sanitizeTrendConfig(config);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    if (!universeSymbols.length) {
      setError(universe === "watch" ? "The watchlist is empty." : "This book has no holdings.");
      return;
    }
    setBusy(true);
    setError("");
    setRows([]);
    const next: Row[] = [];
    try {
      for (let i = 0; i < universeSymbols.length; i += 8) {
        const chunk = universeSymbols.slice(i, i + 8);
        setProgress(`Reading ${Math.min(i + chunk.length, universeSymbols.length)} of ${universeSymbols.length}`);
        const pack = await apiTrendTemplate({
          symbols: chunk,
          bench: "^NSEI",
          side,
          config: parsed.config,
          excludeForming: true,
        });
        if (pack.benchMissing) {
          setError("Nifty daily history did not come back, so relative strength is unknown and nothing can qualify.");
        }
        next.push(...(pack.rows as Row[]));
        setRows(next.slice());
        setStamp(pack.asOf);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The scan failed.");
    } finally {
      setBusy(false);
      setProgress("");
      setSelected(0);
    }
  }

  function saveSetup() {
    const parsed = sanitizeTrendConfig(config);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    const name = setupName.trim().slice(0, 60) || "Trend template";
    const row: Setup = { name, side, config: parsed.config, at: new Date().toISOString() };
    const stored = [row, ...setups.filter((item) => item.name !== name)].slice(0, 20);
    setSetups(stored);
    localStorage.setItem(SETUP_KEY, JSON.stringify(stored));
  }

  function setField(key: keyof TrendConfig, value: string) {
    if (key === "minAvgVolume" && value.trim() === "") {
      setConfig((prev) => ({ ...prev, minAvgVolume: null }));
      return;
    }
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    setConfig((prev) => ({ ...prev, [key]: n }));
  }

  return (
    <div className="mt-4">
      <p className="max-w-3xl text-sm text-muted">
        A long-trend checklist on daily candles. Defaults are 50, 150 and 200 sessions, a rising or falling 200-session average over 21 sessions, distance from the last 252-session high and low, and return versus Nifty over 63 sessions. This is Kosh’s checklist, not Scan the Charts, and the excess return is not an IBD rank. A missing figure does not pass. NSE names are not filled from BSE.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-2 text-[12px]">
        <label className="flex flex-col gap-1">
          Side
          <select aria-label="Trend side" className="h-8 rounded-sm bg-surface px-2" value={side} onChange={(e) => setSide(e.target.value === "bear" ? "bear" : "bull")}>
            <option value="bull">Bullish</option>
            <option value="bear">Bearish</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Universe
          <select aria-label="Trend universe" className="h-8 rounded-sm bg-surface px-2" value={universe} onChange={(e) => setUniverse(e.target.value === "watch" ? "watch" : e.target.value === "book" ? "book" : "nifty")}>
            <option value="nifty">Nifty 50</option>
            <option value="watch">Watchlist</option>
            <option value="book">Portfolio holdings</option>
          </select>
        </label>
        {([
          ["fast", "Fast"],
          ["mid", "Mid"],
          ["slow", "Slow"],
          ["slopeBars", "Slope bars"],
          ["maxOffHighPct", "High %"],
          ["minLiftFromLowPct", "Low %"],
          ["rsSessions", "RS bars"],
          ["minExcessPct", "Excess pts"],
        ] as const).map(([key, label]) => (
          <label key={key} className="flex flex-col gap-1">
            {label}
            <input aria-label={label} className="h-8 w-16 rounded-sm bg-surface px-2" value={String(config[key])} onChange={(e) => setField(key, e.target.value)} />
          </label>
        ))}
        <label className="flex flex-col gap-1">
          Min volume
          <input aria-label="Minimum average volume" className="h-8 w-24 rounded-sm bg-surface px-2" placeholder="optional" value={config.minAvgVolume ?? ""} onChange={(e) => setField("minAvgVolume", e.target.value)} />
        </label>
        <button type="button" className="h-8 rounded-sm bg-accent px-3 text-accent-fg" disabled={busy} onClick={() => void run()}>
          {busy ? progress || "Reading" : `Run ${universeSymbols.length} names`}
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
        <input aria-label="Setup name" className="h-8 w-40 rounded-sm bg-surface px-2" value={setupName} onChange={(e) => setSetupName(e.target.value)} />
        <button type="button" className="h-8 rounded-sm bg-surface px-2" onClick={saveSetup}>Save on this device</button>
        {setups.map((setup) => (
          <button
            key={setup.name}
            type="button"
            className="h-8 rounded-sm px-2 text-muted"
            onClick={() => {
              setSide(setup.side);
              setConfig(setup.config);
              setSetupName(setup.name);
            }}
          >
            {setup.name}
          </button>
        ))}
        <span className="text-subtle">Saved setups stay on this device. The same name replaces the older copy.</span>
      </div>
      {error ? <p className="mt-2 text-[12px] text-down">{error}</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
        <input aria-label="Find a result" className="h-8 w-40 rounded-sm bg-surface px-2" placeholder="Find" value={query} onChange={(e) => setQuery(e.target.value)} />
        <label className="flex items-center gap-1 text-muted">
          <input type="checkbox" checked={onlyPass} onChange={(e) => setOnlyPass(e.target.checked)} />
          Qualified only
        </label>
        <span className="text-subtle">{stamp ? `Calculated ${new Date(stamp).toLocaleString("en-IN")}` : "Nothing calculated yet."}</span>
        <span className="text-subtle">{shown.filter((row) => row.qualifies).length} qualified of {shown.length} shown.</span>
      </div>
      <div className="mt-2 overflow-x-auto rounded-lg bg-surface shadow-[var(--shadow-border)]">
        <table className="w-full min-w-[920px] text-left text-[12px]">
          <thead className="sticky top-0 bg-surface">
            <tr>
              {COLS.map(([key, label]) => (
                <th key={key} className={cn("px-2 py-2 font-medium", key !== "symbol" && key !== "name" && key !== "exchange" && "text-right")}>
                  <button
                    type="button"
                    className={cn("text-[10px] tracking-[0.06em] uppercase", sort.key === key ? "text-fg" : "text-subtle")}
                    onClick={() => setSort((cur) => ({ key, dir: cur.key === key && cur.dir === "desc" ? "asc" : "desc" }))}
                  >
                    {key === "maFast" ? config.fast : key === "maMid" ? config.mid : key === "maSlow" ? config.slow : label}
                    {sort.key === key ? (sort.dir === "desc" ? " ↓" : " ↑") : ""}
                  </button>
                </th>
              ))}
              <th className="px-2 py-2 text-[10px] tracking-[0.06em] text-subtle uppercase">Status</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row, index) => (
              <tr
                key={row.symbol}
                className={cn("border-t border-border/70", open?.symbol === row.symbol && "bg-surface-2")}
                onClick={() => setSelected(index)}
              >
                <td className="px-2 py-1.5 font-medium">{row.symbol.replace(/\.NS$/i, "")}</td>
                <td className="max-w-[160px] truncate px-2 py-1.5 text-muted">{row.name || "—"}</td>
                <td className="px-2 py-1.5 text-muted">{row.exchange || "—"}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular">{row.price != null ? fmtPx(row.price) : "—"}</td>
                <td className={cn("px-2 py-1.5 text-right font-mono tabular", (row.dayPct || 0) >= 0 ? "text-up" : "text-down")}>{signed(row.dayPct)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular">{signed(row.weekPct)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular">{signed(row.monthPct)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular">{signed(row.offHigh)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular">{signed(row.offLow)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular">{num(row.maFast)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular">{num(row.maMid)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular">{num(row.maSlow)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular">{signed(row.excessPct)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular">{row.passed ?? "—"}/{(row.passed || 0) + (row.failed || 0) + (row.unknown || 0) || "—"}</td>
                <td className="px-2 py-1.5">{row.missing ? "No series" : row.qualifies ? "Qualified" : row.unknown ? "Incomplete" : "Not qualified"}</td>
              </tr>
            ))}
            {!shown.length ? (
              <tr>
                <td colSpan={15} className="px-3 py-6 text-muted">Run the checklist to calculate it. An empty table is not a result.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {open ? (
        <section className="mt-3 rounded-lg bg-surface p-3 shadow-[var(--shadow-border)]" aria-label="Condition breakdown">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold">{open.name || open.symbol}</h2>
              <p className="text-[12px] text-subtle">
                {open.qualifies ? "Every listed condition passed." : "Not every condition passed."} {open.note || ""}
              </p>
            </div>
            <div className="flex gap-2 text-[12px]">
              <button type="button" className="h-8 rounded-sm bg-bg px-2" disabled={!shown.length} onClick={() => setSelected((n) => (n - 1 + shown.length) % shown.length)}>Previous</button>
              <button type="button" className="h-8 rounded-sm bg-bg px-2" disabled={!shown.length} onClick={() => setSelected((n) => (n + 1) % shown.length)}>Next</button>
              <Link to="/markets" search={terminalSearch(open.symbol, open.name)} className="inline-flex h-8 items-center rounded-sm bg-accent px-2 text-accent-fg">Open in Terminal</Link>
            </div>
          </div>
          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
            {(open.checks || []).map((item) => (
              <li key={item.id} className="rounded-sm bg-bg px-2 py-1.5 text-[12px]">
                <span className={item.passed === true ? "text-up" : item.passed === false ? "text-down" : "text-warn"}>{item.passed === true ? "Passed" : item.passed === false ? "Failed" : "Unknown"}</span>
                <span className="ml-2 font-medium">{item.label}</span>
                <div className="text-muted">{item.detail}</div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
