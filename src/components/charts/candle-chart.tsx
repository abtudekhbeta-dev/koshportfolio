import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import type { ChartMark, OhlcBar } from "@/lib/kosh/types";
import {
  atr,
  bollinger,
  chartStructure,
  ema,
  fmtVol,
  lastNum,
  macd,
  rsi,
  sma,
  stoch,
  supertrend,
  vwap,
  volumeProfile,
  priorDayRange,
  sessionOpeningRange,
} from "@/lib/kosh/ohlc";
import { detectPatterns, patternStatusLabel, type PatternHit } from "@/lib/kosh/patterns";
import { applyDrag, channelOffFromThird, hitTest, magnetPrice, positionMetrics, type HitMode } from "@/lib/kosh/draw-hit";
import { fmtPct, fmtPx } from "@/lib/kosh/engine";
import { volumeBarPx } from "@/lib/kosh/volume-scale";
import { clampLookback, fetchSpec, INTERVALS, LOOKBACKS } from "@/lib/kosh/candle-spec";
import { panBy, zoomRightEdge, atLatest, resetView } from "@/lib/kosh/chart-nav";
import { applyHistoricalFx, adjustOhlcToBenchmark } from "@/lib/kosh/relative";
import { resolveBench } from "@/lib/kosh/benchmarks";
import { histInit, histPush, histRedo, histUndo, type DrawHist } from "@/lib/kosh/draw-history";
import { projectTimeToX, projectXToTime } from "@/lib/kosh/draw-coords";
import { apiOhlc } from "@/lib/kosh/api";
import { AdjustMenu } from "@/components/charts/adjust-menu";
import { useChartFullscreen } from "@/components/charts/use-fullscreen";
import { Tooltip } from "@/components/ui/tooltip";
import { Seg } from "@/components/seg";
import { cn } from "@/lib/utils";
import { bareSymbol, drawKey, newDrawId, useKosh, type DrawKind, type DrawShape } from "@/lib/store";
import {
  Minus,
  Plus,
  MoveRight,
  Square,
  Spline,
  Layers,
  Undo2,
  Trash2,
  MousePointer2,
  Maximize2,
  Minimize2,
  Download,
  ArrowUpRight,
  ArrowDownRight,
  Columns2,
  Play,
  Pause,
  Magnet,
  Crosshair,
  UnfoldVertical,
} from "lucide-react";

const UP = "var(--color-up)";
const DOWN = "var(--color-down)";
const GRID = "var(--color-chart-grid)";
const TICK = "var(--color-subtle)";
const MA20 = "var(--color-chart)";
const MA50 = "var(--color-warn)";
const MA200 = "var(--color-chart-bench)";
const CMP = "var(--color-warn)";
const INK = "var(--color-fg)";
const ACCENT = "var(--color-accent)";
const VW = 900;
const PAD = { l: 12, r: 58, t: 12, b: 22 };
const VOL_H = 64;
/** Visible bars by timeframe — pan/zoom for more, like TradingView. */
const TF_VIEW: Record<string, number> = {
  "1m": 375,
  "5m": 375,
  "15m": 260,
  "30m": 260,
  "1H": 250,
  "1D": 252,
  "1W": 156,
  "1M": 120,
};
const OSC_H = 52;
const FIBS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const EMPTY_BARS: OhlcBar[] = [];

export type ChartStyle = "candle" | "bar" | "line" | "area";
export type IndId = "ma20" | "ma50" | "ma200" | "bb" | "ema21" | "vwap" | "rsi" | "macd" | "stoch" | "atr" | "supertrend" | "vp";
export type ToolId = "pan" | DrawKind;

function nice(v: number) {
  if (!Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a >= 1000) return v.toFixed(0);
  if (a >= 100) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  return v.toFixed(3);
}

function fmtT(t: number, intra: boolean) {
  const d = new Date((t + 19800) * 1000);
  const y = String(d.getUTCFullYear()).slice(2);
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  if (!intra) return `${y}-${m}-${day}`;
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${day}-${m} ${hh}:${mm}`;
}

function alignCompare(src: OhlcBar[], cmp: OhlcBar[]) {
  if (!cmp.length) return src.map(() => null as number | null);
  let j = 0;
  let last: number | null = null;
  return src.map((b) => {
    while (j < cmp.length && cmp[j].t <= b.t) {
      last = cmp[j].c;
      j += 1;
    }
    return last;
  });
}

type Layout = {
  n: number;
  xOf: (i: number) => number;
  yOf: (v: number) => number;
  vOf: (y: number) => number;
  iOf: (x: number) => number;
  plotTop: number;
  plotBot: number;
  left: number;
  right: number;
  vw: number;
  vh: number;
  src: OhlcBar[];
  rel: boolean;
  base: number;
};

function tToX(t: number, src: OhlcBar[], xOf: (i: number) => number): number {
  return projectTimeToX(t, src, xOf);
}

function PlotSvg({
  src,
  style,
  inds,
  intra,
  logScale,
  compare,
  indexScale = false,
  measure,
  vh,
  volOn,
  levels,
  showLevels,
  sessionLevels,
}: {
  src: OhlcBar[];
  style: ChartStyle;
  inds: Record<IndId, boolean>;
  intra: boolean;
  logScale: boolean;
  compare: (number | null)[];
  /** Both series are already indexed to 100. Do not convert them to percent-from-first. */
  indexScale?: boolean;
  measure: [number, number] | null;
  vh: number;
  volOn: boolean;
  levels?: { high52?: number; low52?: number; prev?: number };
  showLevels?: boolean;
  sessionLevels?: { orH?: number; orL?: number; pdh?: number; pdl?: number };
}) {
  const n = src.length;
  const closes = src.map((b) => b.c);
  const ma20 = sma(closes, 20);
  const ma50 = sma(closes, 50);
  const ma200 = sma(closes, 200);
  const e21 = ema(closes, 21);
  const bb = bollinger(closes, 20, 2);
  const vw = vwap(src);
  const rsis = rsi(closes, 14);
  const mac = macd(closes);
  const sto = stoch(src);
  const showRsi = inds.rsi;
  const showMacd = inds.macd;
  const showSto = inds.stoch;
  const showAtr = Boolean(inds.atr);
  const oscN = (showRsi ? 1 : 0) + (showMacd ? 1 : 0) + (showSto ? 1 : 0) + (showAtr ? 1 : 0);
  const volH = volOn ? VOL_H : 0;
  const plotH = vh - PAD.t - PAD.b - volH - oscN * OSC_H;
  const volTop = PAD.t + plotH;
  let oscTop = volTop + VOL_H;
  const rsiTop = showRsi ? oscTop : 0;
  if (showRsi) oscTop += OSC_H;
  const macdTop = showMacd ? oscTop : 0;
  if (showMacd) oscTop += OSC_H;
  const stoTop = showSto ? oscTop : 0;
  if (showSto) oscTop += OSC_H;
  const atrTop = showAtr ? oscTop : 0;
  const atrVals = showAtr ? atr(src) : [];
  const st = inds.supertrend ? supertrend(src) : null;
  const vpBins = inds.vp ? volumeProfile(src, 22) : [];
  const maxVp = Math.max(...vpBins.map((x) => x.vol), 1);

  const rel = !indexScale && compare.some((x) => x != null);
  const showCmp = compare.some((x) => x != null);
  const base = src[0]?.c || 1;
  const cmpBase = compare.find((x) => x != null && x > 0) || 1;
  const yVal = (v: number) => (rel ? (v / base - 1) * 100 : v);

  let hi = -Infinity;
  let lo = Infinity;
  const consider = (v: number | null | undefined) => {
    if (v == null || !Number.isFinite(v) || (v <= 0 && logScale && !rel)) return;
    const y = rel ? yVal(v) : v;
    if (y > hi) hi = y;
    if (y < lo) lo = y;
  };
  for (const b of src) {
    consider(b.h);
    consider(b.l);
    consider(b.c);
  }
  if (inds.ma20) ma20.forEach((v) => consider(v ?? undefined));
  if (inds.ma50) ma50.forEach((v) => consider(v ?? undefined));
  if (inds.ma200) ma200.forEach((v) => consider(v ?? undefined));
  if (rel) compare.forEach((v) => v != null && v > 0 && consider(base * (v / cmpBase)));
  if (indexScale) compare.forEach((v) => v != null && v > 0 && consider(v));
  if (!Number.isFinite(hi) || !Number.isFinite(lo) || hi === lo) {
    hi = rel ? 2 : src[n - 1]?.c || 1;
    lo = rel ? -2 : hi * 0.98;
  }
  const span = hi - lo || 1;
  const pad = span * 0.06;
  const yHi = hi + pad;
  const yLo = lo - pad;
  const maxV = Math.max(...src.map((b) => b.v), 1);
  const useLog = logScale && !rel && yLo > 0;
  const ly = (v: number) => (useLog ? Math.log(Math.max(v, 1e-9)) : v);
  const yTop = ly(yHi);
  const yBot = ly(yLo);

  function xOf(i: number) {
    const w = VW - PAD.l - PAD.r;
    return PAD.l + (n <= 1 ? w / 2 : (i / (n - 1)) * w);
  }
  function yOf(v: number) {
    const lv = ly(rel ? yVal(v) : v);
    return PAD.t + ((yTop - lv) / (yTop - yBot || 1)) * plotH;
  }
  function linePath(vals: (number | null)[], map = (v: number) => v) {
    const parts: string[] = [];
    let drawing = false;
    for (let i = 0; i < n; i++) {
      const v = vals[i];
      if (v == null || !Number.isFinite(v)) {
        drawing = false;
        continue;
      }
      parts.push(`${drawing ? "L" : "M"}${xOf(i).toFixed(1)} ${yOf(map(v)).toFixed(1)}`);
      drawing = true;
    }
    return parts.join(" ");
  }

  const closePath = linePath(closes);
  const areaPath = closePath
    ? `${closePath} L${xOf(n - 1).toFixed(1)} ${yOf(rel ? base * (1 + yLo / 100) : yLo).toFixed(1)} L${xOf(0).toFixed(1)} ${yOf(rel ? base * (1 + yLo / 100) : yLo).toFixed(1)} Z`
    : "";

  const yTicks = [0, 1, 2, 3, 4].map((i) => {
    const raw = yLo + ((yHi - yLo) * i) / 4;
    return rel ? base * (1 + raw / 100) : raw;
  });
  const xCount = Math.min(6, n);
  const xIdx = n ? Array.from({ length: xCount }, (_, i) => Math.round((i * (n - 1)) / Math.max(1, xCount - 1))) : [];
  const bw = Math.max(1.2, ((VW - PAD.l - PAD.r) / Math.max(1, n)) * 0.7);
  const last = src[n - 1];
  const upLast = last && last.c >= last.o;

  function oscPath(vals: (number | null)[], top: number, loB: number, hiB: number) {
    const parts: string[] = [];
    let drawing = false;
    for (let i = 0; i < n; i++) {
      const v = vals[i];
      if (v == null) {
        drawing = false;
        continue;
      }
      const y = top + ((hiB - v) / (hiB - loB || 1)) * (OSC_H - 8);
      parts.push(`${drawing ? "L" : "M"}${xOf(i).toFixed(1)} ${y.toFixed(1)}`);
      drawing = true;
    }
    return parts.join(" ");
  }

  return (
    <svg
      viewBox={`0 0 ${VW} ${vh}`}
      width="100%"
      height={vh}
      preserveAspectRatio="none"
      className="kosh-candle-svg"
      data-points={n}
    >
      <rect x="0" y="0" width={VW} height={vh} fill="var(--color-surface)" />
      {yTicks.map((v) => (
        <g key={v}>
          <line x1={PAD.l} y1={yOf(v)} x2={VW - PAD.r} y2={yOf(v)} stroke={GRID} strokeWidth="1" />
          <text
            x={VW - PAD.r + 6}
            y={yOf(v)}
            fill={TICK}
            fontSize="10"
            fontFamily="IBM Plex Mono, ui-monospace, monospace"
            textAnchor="start"
            dominantBaseline="middle"
          >
            {rel ? (yVal(v) >= 0 ? "+" : "") + yVal(v).toFixed(1) + "%" : nice(v)}
          </text>
        </g>
      ))}
      {xIdx.map((i) => (
        <text
          key={src[i].t}
          x={xOf(i)}
          y={vh - 6}
          fill={TICK}
          fontSize="10"
          fontFamily="IBM Plex Mono, ui-monospace, monospace"
          textAnchor="middle"
        >
          {fmtT(src[i].t, intra)}
        </text>
      ))}

      {style === "area" && areaPath ? <path d={areaPath} fill={upLast ? UP : DOWN} fillOpacity="0.14" stroke="none" /> : null}
      {style === "line" || style === "area" ? (
        <path d={closePath} fill="none" stroke={upLast ? UP : DOWN} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="nonScalingStroke" />
      ) : null}

      {style === "candle" || style === "bar"
        ? src.map((b, i) => {
            const up = b.c >= b.o;
            const color = up ? UP : DOWN;
            const x = xOf(i);
            const yH = yOf(b.h);
            const yL = yOf(b.l);
            const yO = yOf(b.o);
            const yC = yOf(b.c);
            const top = Math.min(yO, yC);
            const h = Math.max(1.2, Math.abs(yC - yO));
            if (style === "bar") {
              return (
                <g key={b.t}>
                  <line x1={x} y1={yH} x2={x} y2={yL} stroke={color} strokeWidth="1.4" vectorEffect="nonScalingStroke" />
                  <line x1={x - bw / 2} y1={yO} x2={x} y2={yO} stroke={color} strokeWidth="1.4" vectorEffect="nonScalingStroke" />
                  <line x1={x} y1={yC} x2={x + bw / 2} y2={yC} stroke={color} strokeWidth="1.4" vectorEffect="nonScalingStroke" />
                </g>
              );
            }
            return (
              <g key={b.t}>
                <line x1={x} y1={yH} x2={x} y2={yL} stroke={color} strokeWidth="1.2" vectorEffect="nonScalingStroke" />
                <rect x={x - bw / 2} y={top} width={bw} height={h} fill={color} />
              </g>
            );
          })
        : null}

      {volOn
        ? src.map((b, i) => {
            const h = Math.max(1, volumeBarPx(b.v, maxV, VOL_H - 10));
            return (
              <rect
                key={"v" + b.t}
                x={xOf(i) - bw / 2}
                y={volTop + (VOL_H - 10) - h}
                width={bw}
                height={h}
                fill={b.c >= b.o ? UP : DOWN}
                opacity="0.35"
              />
            );
          })
        : null}

      {inds.bb && bb.upper.some((x) => x != null) ? (
        <>
          <path d={linePath(bb.upper)} fill="none" stroke={MA20} strokeOpacity="0.35" strokeWidth="1" />
          <path d={linePath(bb.lower)} fill="none" stroke={MA20} strokeOpacity="0.35" strokeWidth="1" />
        </>
      ) : null}
      {inds.ma20 ? <path d={linePath(ma20)} fill="none" stroke={MA20} strokeWidth="1.4" vectorEffect="nonScalingStroke" /> : null}
      {inds.ma50 ? <path d={linePath(ma50)} fill="none" stroke={MA50} strokeWidth="1.4" vectorEffect="nonScalingStroke" /> : null}
      {inds.ma200 ? <path d={linePath(ma200)} fill="none" stroke={MA200} strokeWidth="1.6" vectorEffect="nonScalingStroke" /> : null}
      {inds.ema21 ? <path d={linePath(e21)} fill="none" stroke={DOWN} strokeWidth="1.3" strokeDasharray="4 3" vectorEffect="nonScalingStroke" /> : null}
      {inds.vwap ? <path d={linePath(vw)} fill="none" stroke={MA50} strokeWidth="1.3" vectorEffect="nonScalingStroke" /> : null}
      {showCmp ? (
        <path
          d={linePath(compare, rel ? (v) => base * (v / cmpBase) : (v) => v)}
          fill="none"
          stroke={CMP}
          strokeWidth="1.6"
          vectorEffect="nonScalingStroke"
        />
      ) : null}

      {measure ? (
        <g>
          <line x1={xOf(measure[0])} y1={yOf(src[measure[0]].c)} x2={xOf(measure[1])} y2={yOf(src[measure[1]].c)} stroke={INK} strokeWidth="1.2" strokeDasharray="4 3" />
          <circle cx={xOf(measure[0])} cy={yOf(src[measure[0]].c)} r="3" fill={INK} />
          <circle cx={xOf(measure[1])} cy={yOf(src[measure[1]].c)} r="3" fill={INK} />
        </g>
      ) : null}

      {showRsi
        ? [30, 50, 70].map((lv) => {
            const y = rsiTop + ((100 - lv) / 100) * (OSC_H - 8);
            return <line key={lv} x1={PAD.l} y1={y} x2={VW - PAD.r} y2={y} stroke={GRID} strokeWidth="1" />;
          })
        : null}
      {showRsi ? <path d={oscPath(rsis, rsiTop, 0, 100)} fill="none" stroke={MA20} strokeWidth="1.4" vectorEffect="nonScalingStroke" /> : null}

      {showMacd
        ? src.map((_, i) => {
            const h = mac.hist[i];
            if (h == null) return null;
            const mag = Math.max(...mac.hist.map((x) => Math.abs(x || 0)), 0.01);
            const mid = macdTop + (OSC_H - 8) / 2;
            const hh = (h / mag) * ((OSC_H - 12) / 2);
            return (
              <rect
                key={"mh" + i}
                x={xOf(i) - bw / 2}
                y={hh >= 0 ? mid - hh : mid}
                width={bw}
                height={Math.max(1, Math.abs(hh))}
                fill={h >= 0 ? UP : DOWN}
                opacity="0.45"
              />
            );
          })
        : null}
      {showMacd ? <path d={oscPath(mac.line, macdTop, -(lastNum(mac.line.map((x) => Math.abs(x || 0))) || 1), lastNum(mac.line.map((x) => Math.abs(x || 0))) || 1)} fill="none" stroke={MA20} strokeWidth="1.2" /> : null}

      {showSto ? <path d={oscPath(sto.k, stoTop, 0, 100)} fill="none" stroke={MA20} strokeWidth="1.3" /> : null}
      {showSto ? <path d={oscPath(sto.d, stoTop, 0, 100)} fill="none" stroke={MA50} strokeWidth="1.2" /> : null}

      {last ? (
        <g>
          <circle cx={xOf(n - 1)} cy={yOf(last.c)} r="3.2" fill={upLast ? UP : DOWN} stroke="var(--color-bg)" strokeWidth="1.2" />
          {!rel ? (
            <>
              <rect
                x={VW - PAD.r}
                y={yOf(last.c) - 8}
                width="52"
                height="16"
                fill={upLast ? UP : DOWN}
              />
              <text
                x={VW - PAD.r + 4}
                y={yOf(last.c) + 3}
                fill="var(--color-accent-fg)"
                fontSize="10"
                fontFamily="IBM Plex Mono, ui-monospace, monospace"
              >
                {nice(last.c)}
              </text>
            </>
          ) : null}
        </g>
      ) : null}

      {!rel && showLevels
        ? (
            [
              { v: levels?.high52, label: "52w H", color: DOWN },
              { v: levels?.low52, label: "52w L", color: UP },
              { v: levels?.prev, label: "Prev", color: TICK },
            ]
              .filter((x): x is { v: number; label: string; color: string } => x.v != null && x.v > 0)
              .filter((x) => x.v <= yHi * 1.04 && x.v >= yLo * 0.96)
              .map((x) => (
                <g key={x.label}>
                  <line
                    x1={PAD.l}
                    y1={yOf(x.v)}
                    x2={VW - PAD.r}
                    y2={yOf(x.v)}
                    stroke={x.color}
                    strokeWidth="1"
                    strokeDasharray="5 4"
                    strokeOpacity="0.75"
                    vectorEffect="nonScalingStroke"
                  />
                  <text
                    x={VW - PAD.r + 4}
                    y={yOf(x.v)}
                    fill={x.color}
                    fontSize="9"
                    fontFamily="IBM Plex Mono, ui-monospace, monospace"
                    dominantBaseline="middle"
                  >
                    {x.label}
                  </text>
                </g>
              ))
          )
        : null}

      {st
        ? src.map((b, i) => {
            if (i === 0 || st.line[i] == null || st.line[i - 1] == null) return null;
            return (
              <line
                key={"st" + b.t}
                x1={xOf(i - 1)}
                y1={yOf(st.line[i - 1] as number)}
                x2={xOf(i)}
                y2={yOf(st.line[i] as number)}
                stroke={st.dir[i] === 1 ? UP : DOWN}
                strokeWidth="1.4"
                vectorEffect="nonScalingStroke"
              />
            );
          })
        : null}

      {vpBins.map((bin) => {
        const w = (bin.vol / maxVp) * 64;
        return (
          <rect
            key={"vp" + bin.price}
            x={VW - PAD.r - w}
            y={yOf(bin.price) - 2}
            width={w}
            height="4"
            fill={MA20}
            opacity="0.28"
          />
        );
      })}

      {showAtr
        ? (() => {
            const hiA = Math.max(...atrVals.map((x) => x || 0), 0.01);
            return <path d={oscPath(atrVals, atrTop, 0, hiA)} fill="none" stroke={MA50} strokeWidth="1.3" vectorEffect="nonScalingStroke" />;
          })()
        : null}

      {!rel && sessionLevels
        ? (
            [
              { v: sessionLevels.orH, label: "ORH", color: ACCENT },
              { v: sessionLevels.orL, label: "ORL", color: ACCENT },
              { v: sessionLevels.pdh, label: "PDH", color: MA50 },
              { v: sessionLevels.pdl, label: "PDL", color: MA50 },
            ]
              .filter((x): x is { v: number; label: string; color: string } => x.v != null && x.v > 0)
              .filter((x) => x.v <= yHi * 1.04 && x.v >= yLo * 0.96)
              .map((x) => (
                <g key={x.label}>
                  <line
                    x1={PAD.l}
                    y1={yOf(x.v)}
                    x2={VW - PAD.r}
                    y2={yOf(x.v)}
                    stroke={x.color}
                    strokeWidth="1"
                    strokeDasharray="2 4"
                    strokeOpacity="0.8"
                    vectorEffect="nonScalingStroke"
                  />
                  <text
                    x={VW - PAD.r + 4}
                    y={yOf(x.v)}
                    fill={x.color}
                    fontSize="9"
                    fontFamily="IBM Plex Mono, ui-monospace, monospace"
                    dominantBaseline="middle"
                  >
                    {x.label}
                  </text>
                </g>
              ))
          )
        : null}
    </svg>
  );
}

const MemoPlot = memo(PlotSvg);

function ShapeSvg({
  s,
  src,
  xOf,
  yOf,
  right,
  selected,
}: {
  s: DrawShape;
  src: OhlcBar[];
  xOf: (i: number) => number;
  yOf: (v: number) => number;
  right: number;
  selected?: boolean;
}) {
  const x0 = tToX(s.t0, src, xOf);
  const y0 = yOf(s.y0);
  const x1 = tToX(s.t1 ?? s.t0, src, xOf);
  const y1 = yOf(s.y1 ?? s.y0);
  const stroke = selected ? "var(--color-fg)" : ACCENT;
  const w = selected ? 1.8 : 1.2;
  const handles = selected ? (
    <g>
      <rect x={x0 - 4} y={y0 - 4} width="8" height="8" fill="var(--color-bg)" stroke={stroke} strokeWidth="1.2" />
      {s.kind !== "hline" && s.kind !== "vline" ? (
        <rect x={x1 - 4} y={y1 - 4} width="8" height="8" fill="var(--color-bg)" stroke={stroke} strokeWidth="1.2" />
      ) : null}
    </g>
  ) : null;
  if (s.kind === "hline") {
    return (
      <g>
        <line x1={PAD.l} y1={y0} x2={right} y2={y0} stroke={stroke} strokeWidth={w} vectorEffect="nonScalingStroke" />
        <text
          x={right + 4}
          y={y0}
          fill={stroke}
          fontSize="9"
          fontFamily="IBM Plex Mono, ui-monospace, monospace"
          dominantBaseline="middle"
        >
          {nice(s.y0)}
        </text>
        {selected ? (
          <>
            <rect x={PAD.l - 4} y={y0 - 4} width="8" height="8" fill="var(--color-bg)" stroke={stroke} strokeWidth="1.2" />
            <rect x={right - 4} y={y0 - 4} width="8" height="8" fill="var(--color-bg)" stroke={stroke} strokeWidth="1.2" />
          </>
        ) : null}
      </g>
    );
  }
  if (s.kind === "vline") {
    return (
      <g>
        <line x1={x0} y1={0} x2={x0} y2={2000} stroke={stroke} strokeWidth={w} vectorEffect="nonScalingStroke" />
        {handles}
      </g>
    );
  }
  if (s.kind === "long" || s.kind === "short") {
    const color = s.kind === "long" ? UP : DOWN;
    const m = positionMetrics(s);
    const yStop = yOf(m.stop);
    const left = Math.min(x0, x1);
    const width = Math.max(36, Math.abs(x1 - x0));
    const riskTop = Math.min(y0, yStop);
    const rewTop = Math.min(y0, y1);
    return (
      <g>
        <rect x={left} y={rewTop} width={width} height={Math.max(2, Math.abs(y1 - y0))} fill={color} fillOpacity="0.12" />
        <rect x={left} y={riskTop} width={width} height={Math.max(2, Math.abs(yStop - y0))} fill={DOWN} fillOpacity="0.18" />
        <line x1={left} x2={left + width} y1={y0} y2={y0} stroke={INK} strokeWidth={selected ? 1.6 : 1.2} vectorEffect="nonScalingStroke" />
        <line x1={left} x2={left + width} y1={yStop} y2={yStop} stroke={DOWN} strokeWidth={1.2} vectorEffect="nonScalingStroke" />
        <line x1={left} x2={left + width} y1={y1} y2={y1} stroke={UP} strokeWidth={1.2} vectorEffect="nonScalingStroke" />
        <text x={left + width + 4} y={Math.min(y0, y1, yStop) + 10} fill={color} fontSize="9" fontFamily="IBM Plex Sans, system-ui, sans-serif">
          {s.kind === "long" ? "Long" : "Short"} · measurement · R:R {m.rr ? m.rr.toFixed(2) : "—"}
        </text>
        <text x={left + width + 4} y={Math.min(y0, y1, yStop) + 22} fill={TICK} fontSize="9">
          risk {m.riskPct.toFixed(1)}% · reward {m.rewardPct.toFixed(1)}%
        </text>
        {handles}
      </g>
    );
  }
  if (s.kind === "channel") {
    const off = s.off;
    const y0b = off != null ? yOf(s.y0 + off) : y0;
    const y1b = off != null ? yOf((s.y1 ?? s.y0) + off) : y1;
    return (
      <g>
        <line x1={x0} y1={y0} x2={x1} y2={y1} stroke={stroke} strokeWidth={w} vectorEffect="nonScalingStroke" />
        {off != null ? (
          <>
            <line x1={x0} y1={y0b} x2={x1} y2={y1b} stroke={stroke} strokeWidth={w} vectorEffect="nonScalingStroke" />
            <polygon
              points={`${x0},${y0} ${x1},${y1} ${x1},${y1b} ${x0},${y0b}`}
              fill={ACCENT}
              fillOpacity="0.08"
              stroke="none"
            />
          </>
        ) : null}
        {handles}
        {selected && off != null ? (
          <rect
            x={(x0 + x1) / 2 - 4}
            y={(y0b + y1b) / 2 - 4}
            width="8"
            height="8"
            fill="var(--color-bg)"
            stroke={stroke}
            strokeWidth="1.2"
          />
        ) : null}
      </g>
    );
  }
  if (s.kind === "trend") {
    return (
      <g>
        <line x1={x0} y1={y0} x2={x1} y2={y1} stroke={stroke} strokeWidth={selected ? 1.7 : 1.3} vectorEffect="nonScalingStroke" />
        {handles}
      </g>
    );
  }
  if (s.kind === "ray") {
    const dx = x1 - x0 || 0.001;
    const m = (y1 - y0) / dx;
    const xEnd = dx >= 0 ? right : PAD.l;
    const yEnd = y0 + m * (xEnd - x0);
    return (
      <g>
        <line x1={x0} y1={y0} x2={xEnd} y2={yEnd} stroke={stroke} strokeWidth={selected ? 1.7 : 1.3} vectorEffect="nonScalingStroke" />
        {handles}
      </g>
    );
  }
  if (s.kind === "rect") {
    const x = Math.min(x0, x1);
    const y = Math.min(y0, y1);
    return (
      <g>
        <rect
          x={x}
          y={y}
          width={Math.max(2, Math.abs(x1 - x0))}
          height={Math.max(2, Math.abs(y1 - y0))}
          fill={ACCENT}
          fillOpacity="0.08"
          stroke={stroke}
          strokeWidth={w}
        />
        {handles}
      </g>
    );
  }
  const hi = Math.max(s.y0, s.y1 ?? s.y0);
  const lo = Math.min(s.y0, s.y1 ?? s.y0);
  const span = hi - lo || 1;
  return (
    <g>
      {FIBS.map((f) => {
        const px = hi - span * f;
        const y = yOf(px);
        return (
          <g key={f}>
            <line x1={PAD.l} y1={y} x2={right} y2={y} stroke={stroke} strokeOpacity={f === 0 || f === 1 ? 0.95 : 0.55} strokeWidth="1" />
            <text x={PAD.l + 4} y={y - 3} fill={stroke} fontSize="9" fontFamily="IBM Plex Mono, ui-monospace, monospace">
              {(f * 100).toFixed(1)} {nice(px)}
            </text>
          </g>
        );
      })}
      {handles}
    </g>
  );
}

function MarksSvg({
  marks,
  src,
  xOf,
  yOf,
  right,
}: {
  marks: ChartMark[];
  src: OhlcBar[];
  xOf: (i: number) => number;
  yOf: (v: number) => number;
  right: number;
}) {
  return (
    <g>
      {marks.map((m) => {
        const y = yOf(m.price);
        const color = m.tone === "up" ? UP : m.tone === "down" ? DOWN : m.tone === "muted" ? TICK : ACCENT;
        if (m.kind === "sr") {
          return (
            <g key={m.id}>
              <line
                x1={PAD.l}
                y1={y}
                x2={right}
                y2={y}
                stroke={color}
                strokeWidth="1"
                strokeDasharray="3 5"
                strokeOpacity="0.7"
                vectorEffect="nonScalingStroke"
              />
              <text
                x={PAD.l + 4}
                y={y - 3}
                fill={color}
                fontSize="9"
                fontFamily="IBM Plex Mono, ui-monospace, monospace"
              >
                {m.label} {nice(m.price)}
              </text>
            </g>
          );
        }
        const x = m.t != null ? tToX(m.t, src, xOf) : PAD.l;
        return (
          <g key={m.id}>
            <circle cx={x} cy={y} r="3" fill={color} fillOpacity="0.9" />
            <text
              x={x + 5}
              y={y - 5}
              fill={color}
              fontSize="9"
              fontFamily="IBM Plex Sans, system-ui, sans-serif"
            >
              {m.label}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function PatternSvg({
  hits,
  src,
  xOf,
  yOf,
  intervalId,
}: {
  hits: PatternHit[];
  src: OhlcBar[];
  xOf: (i: number) => number;
  yOf: (v: number) => number;
  intervalId: string;
}) {
  const color = (t: PatternHit["tone"]) => (t === "up" ? UP : t === "down" ? DOWN : ACCENT);
  return (
    <g>
      <text
        x={PAD.l + 4}
        y={PAD.t + 12}
        fill={TICK}
        fontSize="10"
        fontFamily="IBM Plex Sans, system-ui, sans-serif"
      >
        {`Patterns on ${intervalId} · last ${src.length} bars`}
      </text>
      {hits.map((h, i) => {
        const pts = h.points
          .map((p) => `${tToX(p.t, src, xOf).toFixed(1)},${yOf(p.price).toFixed(1)}`)
          .join(" ");
        const last = h.points[h.points.length - 1];
        const x = last ? tToX(last.t, src, xOf) : PAD.l;
        const y = last ? yOf(last.price) : PAD.t;
        const c = color(h.tone);
        return (
          <g key={h.kind + String(i)}>
            {h.points.length >= 2 ? (
              <polyline
                points={pts}
                fill="none"
                stroke={c}
                strokeWidth="1.4"
                strokeDasharray="4 3"
                vectorEffect="nonScalingStroke"
              />
            ) : last ? (
              <line
                x1={PAD.l}
                y1={yOf(last.price)}
                x2={VW - PAD.r}
                y2={yOf(last.price)}
                stroke={c}
                strokeWidth="1"
                strokeDasharray="5 4"
                strokeOpacity="0.8"
                vectorEffect="nonScalingStroke"
              />
            ) : null}
            <text
              x={x + 6}
              y={y - 6}
              fill={c}
              fontSize="10"
              fontFamily="IBM Plex Sans, system-ui, sans-serif"
            >
              {h.label} · {patternStatusLabel(h.status)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export function CandleChart({
  bars,
  intra = false,
  compareBars,
  compareLabel,
  symbol,
  high52,
  low52,
  prevClose,
  focus = null,
}: {
  bars: OhlcBar[];
  intra?: boolean;
  compareBars?: OhlcBar[] | null;
  compareLabel?: string;
  symbol?: string;
  high52?: number;
  low52?: number;
  prevClose?: number;
  focus?: { t: number; marks: ChartMark[]; note: string } | null;
}) {
  const prefs = useKosh((s) => s.chartPrefs);
  const patchChartPrefs = useKosh((s) => s.patchChartPrefs);
  const setDrawings = useKosh((s) => s.setDrawings);
  const style = prefs.style;
  const inds = prefs.inds;
  const logScale = prefs.logScale;
  const volOn = prefs.volOn;
  const showLevels = prefs.showLevels === true;
  const sessionOn = prefs.sessionOn !== false;
  const intervalId = prefs.interval;
  const lookback = clampLookback(intervalId, prefs.lookback);
  const spec = fetchSpec(intervalId);
  const queryClient = useQueryClient();
  const live = useQuery({
    queryKey: ["ohlc", symbol || "", spec.range, spec.interval],
    queryFn: () => apiOhlc(symbol || "", spec.range, spec.interval),
    enabled: Boolean(symbol),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
  useEffect(() => {
    if (!symbol) return;
    const near: Record<string, string[]> = {
      "1m": ["5m"],
      "5m": ["1m", "15m"],
      "15m": ["5m", "30m", "1H"],
      "30m": ["15m", "1H"],
      "1H": ["15m", "1D"],
      "1D": ["1H", "1W"],
      "1W": ["1D", "1M"],
      "1M": ["1W", "1D"],
    };
    for (const id of near[intervalId] || []) {
      const s = fetchSpec(id);
      void queryClient.prefetchQuery({
        queryKey: ["ohlc", symbol, s.range, s.interval],
        queryFn: () => apiOhlc(symbol, s.range, s.interval),
        staleTime: 60_000,
      });
    }
  }, [symbol, intervalId, queryClient]);
  const specRef = useRef(spec);
  if (!live.isPlaceholderData) specRef.current = spec;
  const activeSpec = specRef.current;
  const horizon = (live.data && !live.data.missing && live.data.bars?.length ? live.data.bars : bars) || EMPTY_BARS;
  const chartMode = prefs.chartMode || "price";
  const chartBench = prefs.chartBench || "nifty";
  const benchMeta = resolveBench(chartBench);
  const chartHeight = prefs.chartHeight || 580;
  const benchQ = useQuery({
    queryKey: ["ohlc", benchMeta.symbol, "5y", "1d"],
    queryFn: () => apiOhlc(benchMeta.symbol, "5y", "1d"),
    enabled: chartMode === "bench",
    staleTime: 60_000,
  });
  const fxQ = useQuery({
    queryKey: ["ohlc", "INR=X", "5y", "1d"],
    queryFn: () => apiOhlc("INR=X", "5y", "1d"),
    enabled: chartMode === "usd",
    staleTime: 60_000,
  });
  const priceHorizon = useMemo(() => {
    if (chartMode !== "usd") return horizon;
    const adj = applyHistoricalFx(horizon, fxQ.data?.bars || []);
    return adj.bars.length >= 2 ? adj.bars : horizon;
  }, [chartMode, horizon, fxQ.data]);
  const cmpSource = chartMode === "bench" ? benchQ.data?.bars || [] : compareBars || EMPTY_BARS;
  const chartIntra = live.data && !live.data.missing && live.data.bars?.length ? activeSpec.intra : intra;
  const updating = Boolean(symbol) && live.isFetching;
  const [measureOn, setMeasureOn] = useState(false);
  const [measure, setMeasure] = useState<[number, number] | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const [view, setView] = useState({ start: 0, count: 0 });
  const [tool, setTool] = useState<ToolId>("pan");
  const [toolLock, setToolLock] = useState(false);
  const [draft, setDraft] = useState<DrawShape | null>(null);
  const toolRef = useRef(tool);
  const draftRef = useRef<DrawShape | null>(null);
  const pressRef = useRef<{ created: boolean; x: number; y: number } | null>(null);
  toolRef.current = tool;
  draftRef.current = draft;
  useEffect(() => {
    if (chartMode === "price") return;
    draftRef.current = null;
    setDraft(null);
  }, [chartMode]);
  const drawClicks = useRef(0);
  const cardRef = useRef<HTMLDivElement>(null);
  const { fs, fallback, toggle: toggleFs } = useChartFullscreen(cardRef);
  const [replayOn, setReplayOn] = useState(false);
  const [replayEnd, setReplayEnd] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [replayPick, setReplayPick] = useState(false);
  const magnet = prefs.magnet === true;
  const structOn = prefs.structOn === true;
  const patternsOn = prefs.patternsOn === true;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [layoutGen, setLayoutGen] = useState(0);
  const [openMenu, setOpenMenu] = useState<null | "ind" | "ov">(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const key = symbol ? drawKey(symbol, intervalId) : "";
  const [shapes, setShapes] = useState<DrawShape[]>(() => (key ? useKosh.getState().drawings[key] || [] : []));
  const shapesRef = useRef(shapes);
  shapesRef.current = shapes;
  const drawHist = useRef<DrawHist<DrawShape>>(histInit(shapes));
  const wrapRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const vLine = useRef<HTMLDivElement>(null);
  const hLine = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLDivElement>(null);
  const dateTag = useRef<HTMLDivElement>(null);
  const read = useRef<HTMLDivElement>(null);
  const hoverRaf = useRef(0);
  const layout = useRef<Layout | null>(null);
  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null);
  const shapeDrag = useRef<{ id: string; mode: HitMode; t: number; y: number; orig: DrawShape } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const cmpHorizon = cmpSource;
  const full = priceHorizon;
  const nAll = full.length;
  const count = view.count > 0 ? Math.min(view.count, nAll) : nAll;
  const start = Math.max(0, Math.min(Math.max(0, nAll - count), view.start));
  const sliceEnd = replayOn ? Math.max(8, Math.min(nAll, replayEnd || nAll)) : start + count;
  const sliceStart = replayOn ? 0 : start;
  const windowBars = useMemo(() => full.slice(sliceStart, sliceEnd), [full, sliceStart, sliceEnd]);
  const benchPack = useMemo(
    () =>
      chartMode === "bench"
        ? adjustOhlcToBenchmark(windowBars, benchQ.data?.bars || [], chartIntra ? "time" : "day")
        : null,
    [chartMode, windowBars, benchQ.data, chartIntra],
  );
  const src = benchPack && benchPack.bars.length >= 2 ? benchPack.bars : windowBars;
  const indexScale = false;
  const compare = useMemo(() => {
    if (chartMode === "bench") return src.map(() => null);
    return alignCompare(windowBars, cmpHorizon);
  }, [chartMode, src, windowBars, cmpHorizon]);
  const oscN = (inds.rsi ? 1 : 0) + (inds.macd ? 1 : 0) + (inds.stoch ? 1 : 0) + (inds.atr ? 1 : 0);
  const volH = volOn ? VOL_H : 0;
  const baseH = fs ? Math.max(520, (typeof window !== "undefined" ? window.innerHeight : 800) - 180) : narrow ? 300 : chartHeight;
  const vh = baseH + oscN * OSC_H;
  const last = src[src.length - 1];
  const atrLast = lastNum(atr(src));
  const viewRet = src[0]?.c && last?.c ? (last.c / src[0].c - 1) * 100 : null;
  const barSig = full.length ? `${full[0]?.t}:${full[full.length - 1]?.t}:${full.length}` : "0";
  const structure = useMemo(() => (structOn && src.length >= 20 ? chartStructure(src) : null), [src, structOn]);
  const patterns = useMemo(() => (patternsOn && src.length >= 24 ? detectPatterns(src) : []), [src, patternsOn]);

  useEffect(() => {
    const go = () => setNarrow(window.innerWidth < 640);
    go();
    window.addEventListener("resize", go);
    return () => window.removeEventListener("resize", go);
  }, []);

  useEffect(() => {
    const vis = Math.min(TF_VIEW[intervalId] || 252, nAll || 0);
    if (focus?.t && full.length) {
      let best = 0;
      let gap = Infinity;
      for (let i = 0; i < full.length; i++) {
        const dist = Math.abs(full[i].t - focus.t);
        if (dist < gap) {
          gap = dist;
          best = i;
        }
      }
      const start = Math.max(0, Math.min(Math.max(0, (nAll || 0) - vis), best - Math.floor(vis * 0.62)));
      setView({ start, count: vis });
    } else {
      setView({ start: Math.max(0, (nAll || 0) - vis), count: vis });
    }
    setMeasure(null);
    setPending(null);
    setDraft(null);
    setReplayOn(false);
    setPlaying(false);
    setReplayEnd(nAll);
  }, [full, barSig, nAll, intervalId, focus?.t]);

  useEffect(() => {
    if (!playing || !replayOn) return;
    const id = window.setInterval(() => {
      setReplayEnd((i) => {
        const next = i + Math.max(1, Math.round(nAll / 180));
        if (next >= nAll) {
          setPlaying(false);
          return nAll;
        }
        return next;
      });
    }, 160);
    return () => window.clearInterval(id);
  }, [playing, replayOn, nAll]);

  useEffect(() => {
    const next = key ? useKosh.getState().drawings[key] || [] : [];
    shapesRef.current = next;
    drawHist.current = histInit(next);
    setShapes(next);
    setDraft(null);
    draftRef.current = null;
    drawClicks.current = 0;
  }, [key]);

  function saveChart() {
    const svg = wrapRef.current?.querySelector("svg");
    if (!svg) return;
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${bareSymbol(symbol || "chart")}.svg`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function finishTool() {
    if (!toolLock) setTool("pan");
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tagName = (e.target as HTMLElement | null)?.tagName;
      if (tagName === "INPUT" || tagName === "TEXTAREA") return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        const step = e.shiftKey ? histRedo(drawHist.current) : histUndo(drawHist.current);
        if (!step) return;
        drawHist.current = step.hist;
        shapesRef.current = step.shapes;
        setShapes(step.shapes);
        if (key) setDrawings(key, step.shapes);
        setSelectedId(null);
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedId) {
          e.preventDefault();
          commit(shapes.filter((s) => s.id !== selectedId));
          setSelectedId(null);
        }
        return;
      }
      if (e.key !== "Escape") return;
      if (draft || draftRef.current) {
        draftRef.current = null;
        setDraft(null);
        drawClicks.current = 0;
        setTool("pan");
        setToolLock(false);
        return;
      }
      if (selectedId) {
        setSelectedId(null);
        return;
      }
      if (tool !== "pan") {
        setTool("pan");
        setToolLock(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft, fs, tool, selectedId, shapes, key, commit, setDrawings]);

  function commit(next: DrawShape[]) {
    shapesRef.current = next;
    drawHist.current = histPush(drawHist.current, next);
    setShapes(next);
    if (key) setDrawings(key, next);
  }

  function placeShape(done: DrawShape) {
    commit([...shapesRef.current, done]);
  }

  useEffect(() => {
    const n = src.length;
    const plotH = vh - PAD.t - PAD.b - volH - oscN * OSC_H;
    const rel = !indexScale && compare.some((x) => x != null);
    const base = src[0]?.c || 1;
    let hi = -Infinity;
    let lo = Infinity;
    for (const b of src) {
      if (b.h > hi) hi = b.h;
      if (b.l < lo) lo = b.l;
    }
    if (indexScale) {
      for (const v of compare) {
        if (v != null && v > 0) {
          if (v > hi) hi = v;
          if (v < lo) lo = v;
        }
      }
    }
    if (!Number.isFinite(hi)) {
      hi = last?.c || 1;
      lo = hi * 0.98;
    }
    const yHi = hi + (hi - lo) * 0.06;
    const yLo = lo - (hi - lo) * 0.06;
    const useLog = logScale && !rel && yLo > 0;
    const ly = (v: number) => (useLog ? Math.log(Math.max(v, 1e-9)) : v);
    const yTop = ly(rel ? (yHi / base - 1) * 100 : yHi);
    const yBot = ly(rel ? (yLo / base - 1) * 100 : yLo);
    layout.current = {
      n,
      src,
      rel,
      base,
      vw: VW,
      vh,
      left: PAD.l,
      right: VW - PAD.r,
      plotTop: PAD.t,
      plotBot: PAD.t + plotH,
      xOf: (i) => PAD.l + (n <= 1 ? (VW - PAD.l - PAD.r) / 2 : (i / (n - 1)) * (VW - PAD.l - PAD.r)),
      yOf: (v) => {
        const mapped = rel ? (v / base - 1) * 100 : v;
        const lv = ly(mapped);
        return PAD.t + ((yTop - lv) / (yTop - yBot || 1)) * plotH;
      },
      vOf: (y) => {
        const t = (y - PAD.t) / (plotH || 1);
        const lv = yTop - t * (yTop - yBot);
        const raw = useLog ? Math.exp(lv) : lv;
        return rel ? base * (1 + raw / 100) : raw;
      },
      iOf: (x) => {
        const t = (x - PAD.l) / (VW - PAD.l - PAD.r);
        return Math.round(Math.min(1, Math.max(0, t)) * Math.max(0, n - 1));
      },
    };
    setLayoutGen((g) => g + 1);
  }, [src, vh, oscN, logScale, compare, last, volH, indexScale]);

  function timeAt(x: number) {
    const L = layout.current;
    if (!L || src.length < 1) return 0;
    return projectXToTime(x, src, L.xOf);
  }

  function svgXY(e: { clientX: number; clientY: number }) {
    const el = wrapRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / (r.width || 1)) * VW,
      y: ((e.clientY - r.top) / (r.height || 1)) * vh,
    };
  }

  function paint(i: number, yPx: number) {
    const L = layout.current;
    const b = src[i];
    if (!L || !b) return;
    const xPct = (L.xOf(i) / VW) * 100;
    const yPct = (Math.min(L.plotBot, Math.max(L.plotTop, yPx)) / vh) * 100;
    if (vLine.current) vLine.current.style.left = xPct + "%";
    if (hLine.current) hLine.current.style.top = yPct + "%";
    if (tag.current) {
      tag.current.style.top = yPct + "%";
      tag.current.textContent = nice(L.vOf(yPx));
    }
    if (dateTag.current) {
      dateTag.current.style.left = xPct + "%";
      dateTag.current.style.display = "block";
      dateTag.current.textContent = fmtT(b.t, chartIntra);
    }
    if (read.current) {
      const ch = b.o ? (((b.c - b.o) / b.o) * 100).toFixed(2) + "%" : "";
      read.current.textContent = `${fmtT(b.t, chartIntra)}   O ${nice(b.o)}  H ${nice(b.h)}  L ${nice(b.l)}  C ${nice(b.c)}  ${ch}  Vol ${fmtVol(b.v)}`;
    }
  }

  function snapY(i: number, y: number) {
    const L = layout.current;
    if (!L) return y;
    const raw = L.vOf(y);
    return magnetPrice(src[i], raw, magnet);
  }

  function onMove(e: React.PointerEvent) {
    const L = layout.current;
    if (!L) return;
    const { x, y } = svgXY(e);
    const i = L.iOf(x);
    const price = snapY(i, y);
    if (shapeDrag.current) {
      const d = shapeDrag.current;
      const t = timeAt(x);
      const dt = t - d.t;
      const dy = price - d.y;
      setShapes((list) => list.map((s) => (s.id === d.id ? applyDrag(d.orig, d.mode, dt, dy, t, price) : s)));
      return;
    }
    if (draft && src.length) {
      const live = draftRef.current || draft;
      const t = timeAt(x);
      let next = live;
      if (live.kind === "channel" && drawClicks.current >= 2) {
        next = { ...live, off: channelOffFromThird(live, t, price) };
      } else if ((live.kind === "long" || live.kind === "short") && drawClicks.current >= 2) {
        next = { ...live, t1: t, y1: price };
      } else if ((live.kind === "long" || live.kind === "short") && drawClicks.current === 1) {
        next = { ...live, y2: price, t1: t };
      } else {
        next = { ...live, t1: t, y1: price };
      }
      draftRef.current = next;
      setDraft(next);
    }
    if (drag.current && e.buttons && tool === "pan") {
      const dx = e.clientX - drag.current.x;
      const barW = (wrapRef.current?.getBoundingClientRect().width || 900) / Math.max(1, L.n);
      const shift = Math.round(-dx / Math.max(4, barW));
      if (shift) {
        drag.current.moved = true;
        const next = Math.max(0, Math.min(nAll - count, drag.current.start + shift));
        if (next !== viewRef.current.start) setView({ start: next, count });
      }
      return;
    }
    if (tool === "pan" && !shapeDrag.current) {
      const hit = hitTest(shapes, x, y, src, L.xOf, L.yOf, L.left, L.right, L.plotTop, L.plotBot);
      (e.currentTarget as HTMLElement).style.cursor = hit ? (hit.mode === "body" ? "move" : "grab") : "crosshair";
    }
    if (hoverRaf.current) cancelAnimationFrame(hoverRaf.current);
    const ii = i;
    const yy = y;
    hoverRaf.current = requestAnimationFrame(() => paint(ii, yy));
  }

  function onDown(e: React.PointerEvent) {
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* Capture can throw on a synthetic event. The gesture still follows move and up. */
    }
    const L = layout.current;
    if (!L) return;
    const { x, y } = svgXY(e);
    const i = L.iOf(x);
    const drawingOn = chartMode === "price";
    const active = drawingOn ? toolRef.current : "pan";
    if (active !== "pan" && !replayPick) {
      const price = snapY(i, y);
      const t = timeAt(x);
      const existing = draftRef.current;
      pressRef.current = { created: !existing, x: e.clientX, y: e.clientY };
      if (!existing) {
        const next: DrawShape = { id: newDrawId(), kind: active, t0: t, y0: price, t1: t, y1: price };
        draftRef.current = next;
        drawClicks.current = 1;
        setDraft(next);
      }
      return;
    }
    if (active === "pan" && !replayPick && drawingOn) {
      const hit = hitTest(shapes, x, y, src, L.xOf, L.yOf, L.left, L.right, L.plotTop, L.plotBot);
      if (hit) {
        const orig = shapes.find((s) => s.id === hit.id);
        if (orig) {
          const t = timeAt(x);
          shapeDrag.current = { id: hit.id, mode: hit.mode, t, y: snapY(i, y), orig };
          setSelectedId(hit.id);
          drag.current = { x: e.clientX, start, moved: false };
          return;
        }
      }
      setSelectedId(null);
      drag.current = { x: e.clientX, start, moved: false };
    }
  }

  function onUp(e: React.PointerEvent) {
    const L = layout.current;
    const d = drag.current;
    const sd = shapeDrag.current;
    drag.current = null;
    shapeDrag.current = null;
    if (!L) return;
    const { x, y } = svgXY(e);
    const i = L.iOf(x);
    const bar = src[i];
    const price = snapY(i, y);
    const t = timeAt(x);

    if (sd) {
      const p = Number.isFinite(price) ? price : sd.y;
      const next = shapes.map((s) =>
        s.id === sd.id ? applyDrag(sd.orig, sd.mode, t - sd.t, p - sd.y, t, p) : s,
      );
      commit(next);
      return;
    }

    if (!bar) return;

    if (replayOn && (replayPick || !playing)) {
      if (!d || !d.moved) {
        setReplayEnd(Math.max(8, i + 1));
        setReplayPick(false);
        setPlaying(false);
      }
      return;
    }

    if (toolRef.current !== "pan") {
      const live = draftRef.current;
      const press = pressRef.current;
      pressRef.current = null;
      const moved = press ? Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5 : false;
      const onePoint = toolRef.current === "hline" || toolRef.current === "vline";
      if (press?.created && !moved && !onePoint) return;
      if (!live) return;
      if (onePoint || (moved && live.kind !== "channel" && live.kind !== "long" && live.kind !== "short") || (!press?.created && live.kind !== "channel" && live.kind !== "long" && live.kind !== "short")) {
        const done = { ...live, t1: t, y1: onePoint ? live.y0 : price, ...(onePoint ? { t0: t, y0: price } : {}) };
        placeShape(done);
        setSelectedId(done.id);
        draftRef.current = null;
        setDraft(null);
        drawClicks.current = 0;
        finishTool();
        return;
      }
      if (live.kind === "channel" && drawClicks.current === 1 && !press?.created) {
        drawClicks.current = 2;
        const next = { ...live, t1: t, y1: price };
        draftRef.current = next;
        setDraft(next);
        return;
      }
      if (live.kind === "channel" && drawClicks.current >= 2 && !press?.created) {
        const done = { ...live, off: channelOffFromThird(live, t, price) };
        placeShape(done);
        setSelectedId(done.id);
        draftRef.current = null;
        setDraft(null);
        drawClicks.current = 0;
        finishTool();
        return;
      }
      if ((live.kind === "long" || live.kind === "short") && drawClicks.current === 1 && !press?.created) {
        drawClicks.current = 2;
        const next = { ...live, y2: price, t1: t };
        draftRef.current = next;
        setDraft(next);
        return;
      }
      if ((live.kind === "long" || live.kind === "short") && drawClicks.current >= 2 && !press?.created) {
        const done = { ...live, t1: t, y1: price };
        placeShape(done);
        setSelectedId(done.id);
        draftRef.current = null;
        setDraft(null);
        drawClicks.current = 0;
        finishTool();
        return;
      }
      return;
    }

    if (!d || d.moved || !measureOn) return;
    if (pending == null) {
      setPending(i);
      setMeasure(null);
    } else {
      setMeasure([pending, i]);
      setPending(null);
    }
  }

  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const pinch = e.ctrlKey || e.metaKey;
      const absX = Math.abs(e.deltaX);
      const absY = Math.abs(e.deltaY);
      const pan = !pinch && (e.shiftKey || (absX > absY && absX > 0));
      const zoom = pinch || (!e.shiftKey && absY > 0 && absY >= absX);
      if (!pan && !zoom) return;
      e.preventDefault();
      if (nAll < 30) return;
      const cur = count || nAll;
      if (pan) {
        const raw = absX > absY ? e.deltaX : e.deltaY;
        const dir = raw > 0 ? 1 : -1;
        const step = Math.max(1, Math.round(cur * 0.08)) * dir;
        setView(panBy({ start, count: cur }, nAll, step));
        return;
      }
      setView(zoomRightEdge({ start, count: cur }, nAll, e.deltaY < 0));
    };
    let gestureScale = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureScale = 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      if (nAll < 30) return;
      const scale = Number((e as Event & { scale?: number }).scale || 1);
      if (Math.abs(scale - gestureScale) < 0.03) return;
      const zoomIn = scale > gestureScale;
      gestureScale = scale;
      const cur = count || nAll;
      setView(zoomRightEdge({ start, count: cur }, nAll, zoomIn));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
    };
  }, [nAll, count, start, vh]);

  useEffect(() => {
    if (!openMenu) return;
    const on = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpenMenu(null);
    };
    document.addEventListener("mousedown", on);
    return () => document.removeEventListener("mousedown", on);
  }, [openMenu]);

  function toggle(id: IndId) {
    patchChartPrefs({ inds: { [id]: !inds[id] } });
  }

  const L = layout.current;
  void layoutGen;

  if (src.length < 2) {
    const loading = Boolean(symbol) && (live.isPending || live.isFetching);
    return (
      <div className="rounded-lg bg-surface p-3 sm:p-4 shadow-[var(--shadow-border)]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold tracking-[0.08em] text-subtle uppercase" title="Bar size — 1 minute to 1 month">
              Timeframe
            </span>
            <IntervalBar
              value={intervalId}
              onChange={(id) => patchChartPrefs({ interval: id, lookback: clampLookback(id, lookback) })}
            />
          </label>
        </div>
        <div
          className="mt-3 grid h-[300px] place-items-center text-sm text-muted sm:h-[420px]"
          data-testid="kosh-candle"
          data-lookback={lookback}
          data-interval={intervalId}
          data-points="0"
        >
          {loading ? "Updating candles…" : "Not enough prints to draw this range."}
        </div>
      </div>
    );
  }

  const measTxt =
    measure && src[measure[0]] && src[measure[1]]
      ? (() => {
          const a = src[measure[0]];
          const b = src[measure[1]];
          const pct = a.c ? ((b.c / a.c - 1) * 100).toFixed(2) : "—";
          return `${fmtPx(a.c)} → ${fmtPx(b.c)}  ${pct}%`;
        })()
      : null;

  const tools: { id: ToolId; label: string; icon: typeof Minus }[] = [
    { id: "pan", label: "Select", icon: MousePointer2 },
    { id: "trend", label: "Trend", icon: Spline },
    { id: "hline", label: "H-line", icon: Minus },
    { id: "vline", label: "V-line", icon: UnfoldVertical },
    { id: "ray", label: "Ray", icon: MoveRight },
    { id: "rect", label: "Rect", icon: Square },
    { id: "fib", label: "Fib", icon: Layers },
    { id: "long", label: "Long", icon: ArrowUpRight },
    { id: "short", label: "Short", icon: ArrowDownRight },
    { id: "channel", label: "Channel", icon: Columns2 },
  ];

  const onLatest = !replayOn && atLatest({ start, count }, nAll);
  const card = (
    <div
      ref={cardRef}
      className={cn("rounded-lg bg-surface p-3 shadow-[var(--shadow-border)] sm:p-4", fallback && "kosh-chart-fs", fs && "kosh-fs-live")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 overflow-x-auto">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold tracking-[0.08em] text-subtle uppercase" title="Bar size — 1 minute to 1 month">
              Timeframe
            </span>
            <IntervalBar
              value={intervalId}
              onChange={(id) => patchChartPrefs({ interval: id, lookback: clampLookback(id, lookback) })}
            />
          </label>
        </div>
        <Seg
          value={style}
          onChange={(id) => patchChartPrefs({ style: id as ChartStyle })}
          options={[
            { id: "candle", label: "Candles" },
            { id: "bar", label: "Bars" },
            { id: "line", label: "Line" },
            { id: "area", label: "Area" },
          ]}
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 overflow-x-auto">
        <div className="flex flex-wrap items-center gap-1.5" ref={menuRef}>
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === "ind" ? null : "ind"))}
              className={cn(
                "h-8 rounded-sm px-2.5 text-[11px] font-semibold shadow-[var(--shadow-border)]",
                openMenu === "ind" || Object.values(inds).some(Boolean)
                  ? "bg-chart/15 text-fg"
                  : "bg-bg text-muted",
              )}
            >
              Indicators
            </button>
            {openMenu === "ind" ? (
              <div className="absolute z-20 mt-1 flex max-w-[min(100vw,28rem)] flex-wrap gap-1 rounded-md bg-bg-elevated p-2 shadow-[var(--shadow-border)]">
          {(
            [
              ["ma20", "MA20"],
              ["ma50", "MA50"],
              ["ma200", "MA200"],
              ["ema21", "EMA21"],
              ["bb", "BB"],
              ["vwap", "VWAP"],
              ["rsi", "RSI"],
              ["macd", "MACD"],
              ["stoch", "Stoch"],
              ["atr", "ATR"],
              ["supertrend", "ST"],
              ["vp", "VP"],
            ] as [IndId, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => toggle(id)}
              className={cn(
                "h-8 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]",
                inds[id] ? "bg-surface-2 text-fg" : "bg-bg text-muted",
              )}
            >
              {label}
            </button>
          ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            aria-pressed={logScale}
            aria-label={logScale ? "Log scale on" : "Switch to log scale"}
            onClick={() => patchChartPrefs({ logScale: !logScale })}
            className={cn(
              "h-8 rounded-sm px-2.5 text-[11px] font-semibold shadow-[var(--shadow-border)]",
              logScale ? "bg-surface-2 text-fg" : "bg-bg text-muted",
            )}
          >
            Log
          </button>
          <AdjustMenu />
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === "ov" ? null : "ov"))}
              className={cn(
                "h-8 rounded-sm px-2.5 text-[11px] font-semibold shadow-[var(--shadow-border)]",
                openMenu === "ov" ? "bg-chart/15 text-fg" : "bg-bg text-muted",
              )}
            >
              Overlays
            </button>
            {openMenu === "ov" ? (
              <div className="absolute z-20 mt-1 flex flex-wrap gap-1 rounded-md bg-bg-elevated p-2 shadow-[var(--shadow-border)]">
          <button
            type="button"
            onClick={() => patchChartPrefs({ volOn: !volOn })}
            className={cn("h-8 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", volOn ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
          >
            Volume
          </button>
          <button
            type="button"
            onClick={() => patchChartPrefs({ logScale: !logScale })}
            className={cn("h-8 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", logScale ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
          >
            Log scale
          </button>
          <button
            type="button"
            onClick={() => patchChartPrefs({ showLevels: !showLevels })}
            className={cn("h-8 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", showLevels ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
          >
            52-week high/low
          </button>
          <button
            type="button"
            onClick={() => patchChartPrefs({ sessionOn: !sessionOn })}
            className={cn("h-8 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", sessionOn ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
          >
            Session
          </button>
          <button
            type="button"
            onClick={() => patchChartPrefs({ structOn: !structOn })}
            className={cn("h-8 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", structOn ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
          >
            HH/HL
          </button>
          <button
            type="button"
            onClick={() => patchChartPrefs({ patternsOn: !patternsOn })}
            className={cn("h-8 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", patternsOn ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
          >
            Patterns
          </button>
          <button
            type="button"
            title="Magnet to open / high / low / close"
            onClick={() => patchChartPrefs({ magnet: !magnet })}
            className={cn("inline-flex h-8 items-center gap-1 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", magnet ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
          >
            <Magnet className="size-3.5" />
            Magnet
          </button>
              </div>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setMeasureOn((s) => !s);
              setMeasure(null);
              setPending(null);
              setTool("pan");
              setToolLock(false);
            }}
            className={cn("h-8 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", measureOn ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
          >
            Measure
          </button>
          <button
            type="button"
            onClick={() => {
              setView({ start: 0, count: 0 });
              setReplayOn(false);
              setPlaying(false);
              setReplayEnd(nAll);
            }}
            className="h-8 rounded-sm bg-bg px-2.5 text-[11px] font-medium text-muted shadow-[var(--shadow-border)]"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={() => {
              if (!replayOn) {
                setReplayOn(true);
                setReplayPick(true);
                setPlaying(false);
                setReplayEnd(nAll);
              } else {
                setReplayOn(false);
                setReplayPick(false);
                setPlaying(false);
                setReplayEnd(nAll);
              }
            }}
            className={cn("inline-flex h-8 items-center gap-1 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", replayOn ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
          >
            <Crosshair className="size-3.5" />
            Replay
          </button>
          {replayOn ? (
            <button
              type="button"
              onClick={() => {
                if (playing) setPlaying(false);
                else {
                  if (replayEnd >= nAll) setReplayEnd(Math.max(8, Math.round(nAll * 0.25)));
                  setReplayPick(false);
                  setPlaying(true);
                }
              }}
              className={cn("inline-flex h-8 items-center gap-1 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", playing ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
            >
              {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
              {playing ? "Pause" : "Play"}
            </button>
          ) : null}
          <Tooltip content="Save chart">
            <button
              type="button"
              aria-label="Save chart"
              onClick={saveChart}
              className="inline-flex h-8 items-center rounded-sm bg-bg px-2.5 text-[11px] font-medium text-muted shadow-[var(--shadow-border)]"
            >
              <Download className="size-3.5" />
            </button>
          </Tooltip>
          <Tooltip content="Decrease chart height">
            <button
              type="button"
              aria-label="Decrease chart height"
              onClick={() => patchChartPrefs({ chartHeight: Math.max(360, chartHeight - 40) })}
              className="inline-flex h-8 items-center rounded-sm bg-bg px-2 text-[11px] font-medium text-muted shadow-[var(--shadow-border)]"
            >
              −
            </button>
          </Tooltip>
          <Tooltip content="Increase chart height">
            <button
              type="button"
              aria-label="Increase chart height"
              onClick={() => patchChartPrefs({ chartHeight: Math.min(900, chartHeight + 40) })}
              className="inline-flex h-8 items-center rounded-sm bg-bg px-2 text-[11px] font-medium text-muted shadow-[var(--shadow-border)]"
            >
              +
            </button>
          </Tooltip>
          <Tooltip content={fs ? "Exit fullscreen" : "Fullscreen"}>
            <button
              type="button"
              aria-label={fs ? "Exit fullscreen" : "Fullscreen"}
              onClick={() => void toggleFs()}
              className={cn("inline-flex h-8 items-center rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", fs ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
            >
              {fs ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
            </button>
          </Tooltip>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        {tools.map((t) => {
          const Icon = t.icon;
          const on = tool === t.id;
          return (
            <button
              key={t.id}
              type="button"
              title={t.id === "pan" ? "Pan" : "Draw"}
              onClick={() => {
                setTool(t.id);
                draftRef.current = null;
                setDraft(null);
                drawClicks.current = 0;
                if (t.id !== "pan") setMeasureOn(false);
              }}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]",
                on ? "bg-surface-2 text-fg" : "bg-bg text-muted",
              )}
            >
              <Icon className="size-3.5" />
              {t.label}
              {on && toolLock && t.id !== "pan" ? <span className="size-1.5 rounded-full bg-chart" /> : null}
            </button>
          );
        })}
        <button
          type="button"
          aria-pressed={toolLock}
          title="Keep the drawing tool after each placement"
          onClick={() => setToolLock((value) => !value)}
          className={cn("h-8 rounded-sm px-2.5 text-[11px] font-medium shadow-[var(--shadow-border)]", toolLock ? "bg-surface-2 text-fg" : "bg-bg text-muted")}
        >
          Keep drawing
        </button>
        <button
          type="button"
          title="Undo last drawing change"
          disabled={drawHist.current.past.length < 2 && !draft}
          onClick={() => {
            if (draftRef.current || draft) {
              draftRef.current = null;
              setDraft(null);
              drawClicks.current = 0;
              return;
            }
            const step = histUndo(drawHist.current);
            if (!step) return;
            drawHist.current = step.hist;
            shapesRef.current = step.shapes;
            setShapes(step.shapes);
            if (key) setDrawings(key, step.shapes);
            setSelectedId(null);
          }}
          className="inline-flex h-8 items-center gap-1.5 rounded-sm bg-bg px-2.5 text-[11px] font-medium text-muted shadow-[var(--shadow-border)] disabled:opacity-40"
        >
          <Undo2 className="size-3.5" />
          Undo
        </button>
        <button
          type="button"
          title="Clear drawings"
          disabled={!shapes.length}
          onClick={() => {
            commit([]);
            setDraft(null);
          }}
          className="inline-flex h-8 items-center gap-1.5 rounded-sm bg-bg px-2.5 text-[11px] font-medium text-muted shadow-[var(--shadow-border)] disabled:opacity-40"
        >
          <Trash2 className="size-3.5" />
          Clear
        </button>
        <button
          type="button"
          title="Delete selected drawing"
          disabled={!selectedId}
          onClick={() => {
            if (!selectedId) return;
            commit(shapes.filter((s) => s.id !== selectedId));
            setSelectedId(null);
          }}
          className="inline-flex h-8 items-center gap-1.5 rounded-sm bg-bg px-2.5 text-[11px] font-medium text-muted shadow-[var(--shadow-border)] disabled:opacity-40"
        >
          <Trash2 className="size-3.5" />
          Delete
        </button>
        {selectedId && shapes.find((s) => s.id === selectedId)?.kind === "hline" ? (
          <label className="inline-flex h-8 items-center gap-1.5 rounded-sm bg-bg px-2 text-[11px] text-muted shadow-[var(--shadow-border)]">
            Price
            <input
              key={selectedId + String(shapes.find((s) => s.id === selectedId)?.y0)}
              type="text"
              inputMode="decimal"
              defaultValue={nice(shapes.find((s) => s.id === selectedId)!.y0)}
              className="h-7 w-[4.5rem] bg-transparent font-mono text-[12px] text-fg tabular outline-none"
              onBlur={(e) => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v)) return;
                commit(shapes.map((s) => (s.id === selectedId ? { ...s, y0: v } : s)));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
          </label>
        ) : null}
        <span className="text-[11px] text-subtle">
          {replayOn && (replayPick || !playing)
            ? "Click a candle to set the start, then Play."
            : tool === "pan"
              ? selectedId
                ? "Drag the drawing or a handle. Delete to remove."
                : "Click a drawing to edit · scroll to zoom · drag to pan"
              : toolLock
                ? "Stays selected. Esc or Pan to leave."
                : tool === "hline"
                  ? "Click once to pin a price"
                  : "Two clicks, then back to pan. Double-click the tool to keep it."}
        </span>
      </div>
      <div ref={read} className="mt-2 min-h-4 font-mono text-[11px] text-muted tabular">
        {last ? `${fmtT(last.t, chartIntra)}   O ${nice(last.o)}  H ${nice(last.h)}  L ${nice(last.l)}  C ${nice(last.c)}  Vol ${fmtVol(last.v)}` : ""}
      </div>
      {updating ? <div className="mt-1 text-[11px] text-muted">Updating candles…</div> : null}
      {measTxt ? <div className="mt-1 font-mono text-[11px] text-fg tabular">{measTxt}</div> : null}
      {compareLabel && compare.some((x) => x != null) ? (
        <div className="mt-1 text-[11px] text-warn">Overlaid vs {compareLabel} (both as % from the first print in view)</div>
      ) : chartMode === "bench" ? (
        <div className="mt-1 text-[11px] text-muted">
          {benchPack && benchPack.bars.length >= 2
            ? `${benchMeta.name} adjusted candles. First close in view is 100. The close is the two closes. Wicks are component ratios, not the session extreme of the relative price.${benchPack.dropped ? ` ${benchPack.dropped} bars had no matching index print.` : ""} Not a signal.`
            : benchQ.isPending
              ? `Loading ${benchMeta.name}…`
              : `${benchMeta.name} history unavailable for this window. Price scale unchanged.`}
        </div>
      ) : chartMode === "usd" ? (
        <div className="mt-1 text-[11px] text-muted">
          {fxQ.data?.bars?.length ? "USD using each bar’s historical USD/INR, within 10 days. Not today’s rate, and not a stale rate carried forward." : "USD/INR history unavailable — price scale unchanged."}
        </div>
      ) : null}

      <div
        ref={wrapRef}
        className="kosh-candle relative mt-2 w-full"
        style={{ height: vh }}
        data-testid="kosh-candle"
        data-lookback={lookback}
        data-interval={intervalId}
        data-points={String(src.length)}
      >
        <MemoPlot
          src={src}
          style={style}
          inds={inds}
          intra={chartIntra}
          logScale={logScale}
          compare={compare}
          indexScale={indexScale}
          measure={measure}
          vh={vh}
          volOn={volOn}
          levels={{ high52, low52, prev: prevClose }}
          showLevels={showLevels}
          sessionLevels={
            sessionOn
              ? (() => {
                  const or = chartIntra ? sessionOpeningRange(src, 15) : null;
                  const pd = chartIntra
                    ? priorDayRange(src)
                    : src.length >= 2
                      ? { high: src[src.length - 2].h, low: src[src.length - 2].l }
                      : null;
                  return {
                    orH: or?.high,
                    orL: or?.low,
                    pdh: pd?.high,
                    pdl: pd?.low,
                  };
                })()
              : undefined
          }
        />
        {L && ((chartMode === "price" && (shapes.length || draft || (focus?.marks.length || 0) > 0)) || structure?.marks.length || patternsOn) ? (
          <svg viewBox={`0 0 ${VW} ${vh}`} width="100%" height={vh} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 z-[3]">
            {structure?.marks.length ? (
              <MarksSvg marks={structure.marks} src={src} xOf={L.xOf} yOf={L.yOf} right={L.right} />
            ) : null}
            {chartMode === "price" && focus?.marks.length ? (
              <MarksSvg marks={focus.marks} src={src} xOf={L.xOf} yOf={L.yOf} right={L.right} />
            ) : null}
            {patternsOn ? (
              <PatternSvg hits={patterns} src={src} xOf={L.xOf} yOf={L.yOf} intervalId={intervalId} />
            ) : null}
            {chartMode === "price"
              ? shapes.map((s) => (
                  <g key={s.id} data-kosh-draw={s.kind}>
                    <ShapeSvg s={s} src={src} xOf={L.xOf} yOf={L.yOf} right={L.right} selected={s.id === selectedId} />
                  </g>
                ))
              : null}
            {chartMode === "price" && draft ? <ShapeSvg s={draft} src={src} xOf={L.xOf} yOf={L.yOf} right={L.right} /> : null}
          </svg>
        ) : null}
        {replayOn && (replayPick || !playing) ? (
          <div className="pointer-events-none absolute top-2 left-1/2 z-[6] -translate-x-1/2 rounded-sm bg-bg-elevated px-2 py-1 text-[11px] text-fg shadow-[var(--shadow-border)]">
            Click the chart where replay should start
          </div>
        ) : null}
        <div ref={vLine} className="kosh-cross-v" />
        <div ref={hLine} className="kosh-cross-h" />
        <div ref={tag} className="kosh-px-tag" />
        <div
          ref={dateTag}
          className="kosh-date-tag"
          style={{ display: "none" }}
        />
        <div
          ref={overlayRef}
          className="absolute inset-0 z-10 touch-none"
          style={{ cursor: tool === "pan" ? "crosshair" : "crosshair" }}
          onPointerMove={onMove}
          onPointerDown={onDown}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onPointerLeave={() => {
            if (vLine.current) vLine.current.style.left = "-9px";
            if (hLine.current) hLine.current.style.top = "-9px";
            if (dateTag.current) dateTag.current.style.display = "none";
          }}
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1" data-testid="chart-nav">
        <button
          type="button"
          onClick={() => {
            const cur = viewRef.current.count > 0 ? viewRef.current.count : nAll;
            const startNow = viewRef.current.count > 0 ? viewRef.current.start : 0;
            setView(zoomRightEdge({ start: startNow, count: cur }, nAll, false));
          }}
          className="h-8 rounded-sm bg-bg px-2.5 text-[11px] font-medium text-muted shadow-[var(--shadow-border)]"
        >
          Zoom out
        </button>
        <button
          type="button"
          onClick={() => {
            const cur = viewRef.current.count > 0 ? viewRef.current.count : nAll;
            const startNow = viewRef.current.count > 0 ? viewRef.current.start : 0;
            setView(zoomRightEdge({ start: startNow, count: cur }, nAll, true));
          }}
          className="inline-flex h-8 items-center gap-1 rounded-sm bg-bg px-2.5 text-[11px] font-medium text-muted shadow-[var(--shadow-border)]"
        >
          <Plus className="size-3.5" />
          Zoom in
        </button>
        <button
          type="button"
          disabled={onLatest}
          onClick={() => {
            const vis = Math.min(TF_VIEW[intervalId] || 252, nAll || 0);
            setView(resetView(nAll || 0, vis || 1));
            setReplayOn(false);
            setPlaying(false);
          }}
          className="inline-flex h-8 items-center gap-1 rounded-sm bg-bg px-2.5 text-[11px] font-medium text-muted shadow-[var(--shadow-border)] disabled:opacity-40"
        >
          <MoveRight className="size-3.5" />
          Go to latest
        </button>
        <button
          type="button"
          onClick={() => {
            const vis = Math.min(TF_VIEW[intervalId] || 252, nAll || 0);
            setView(resetView(nAll || 0, vis || 1));
            setReplayOn(false);
            setPlaying(false);
            setReplayEnd(nAll);
          }}
          className="h-8 rounded-sm bg-bg px-2.5 text-[11px] font-medium text-muted shadow-[var(--shadow-border)]"
        >
          Reset view
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-subtle">
        <span className="font-mono tabular">
          {src.length} prints{count && count < nAll ? ` · window of ${nAll}` : ""}
        </span>
        {last ? <span className="font-mono tabular text-fg">{fmtPx(last.c)}</span> : null}
        {viewRet != null ? (
          <span className={cn("font-mono tabular", viewRet >= 0 ? "text-up" : "text-down")}>{fmtPct(viewRet)} in view</span>
        ) : null}
        {atrLast ? <span className="font-mono tabular">ATR14 {nice(atrLast)}</span> : null}
        <span>IST</span>
        {fs ? <span>Esc to exit</span> : null}
        {shapes.length ? <span>{shapes.length} drawing{shapes.length === 1 ? "" : "s"} saved</span> : null}
        {selectedId ? <span>Selected · Delete to remove</span> : null}
        {structure?.clusters.length ? (
          <span className="flex flex-wrap gap-1.5">
            {structure.clusters.slice(0, 4).map((c) => (
              <span key={c.price} className="rounded-sm bg-bg px-1.5 py-0.5 font-mono tabular shadow-[var(--shadow-border)]">
                {c.price >= (last?.c || 0) ? "R" : "S"} {nice(c.price)}
              </span>
            ))}
          </span>
        ) : null}
        <span className="font-mono tabular">{intervalId}</span>
      </div>
    </div>
  );
  if (fallback && typeof document !== "undefined") return createPortal(card, document.body);
  return card;
}

export { clampLookback, fetchSpec, INTERVALS, LOOKBACKS, intervalForLookback, rangeQuery } from "@/lib/kosh/candle-spec";

export function IntervalBar({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  return <Seg value={value} onChange={onChange} options={INTERVALS.map((x) => ({ id: x.id, label: x.label }))} />;
}

export function LookbackBar({
  value,
  onChange,
}: {
  interval?: string;
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <Seg
      value={value}
      onChange={onChange}
      options={LOOKBACKS.map((x) => ({ id: x.id, label: x.label }))}
    />
  );
}

export function RangeBar({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <Seg
      value={value}
      onChange={onChange}
      options={LOOKBACKS.map((x) => ({ id: x.id, label: x.label }))}
    />
  );
}

export const RANGE_QUERY: Record<string, { range: string; interval: string; intra: boolean }> = {
  "1D": { range: "1d", interval: "5m", intra: true },
  "5D": { range: "5d", interval: "15m", intra: true },
  "1H": { range: "1mo", interval: "60m", intra: true },
  "1M": { range: "1mo", interval: "1d", intra: false },
  "3M": { range: "3mo", interval: "1d", intra: false },
  "6M": { range: "6mo", interval: "1d", intra: false },
  "1Y": { range: "1y", interval: "1d", intra: false },
  "1W": { range: "2y", interval: "1wk", intra: false },
  "5Y": { range: "5y", interval: "1wk", intra: false },
  MAX: { range: "max", interval: "1wk", intra: false },
};
