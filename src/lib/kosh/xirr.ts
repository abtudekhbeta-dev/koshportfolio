/** Annualised XIRR from dated buys to today's mark. Not a broker figure. */

export type XirrLine = {
  date: string | null;
  boughtAt?: string | null;
  qty: number;
  avg: number | null;
  px: number;
  value: number;
  lots?: { qty: number; avg: number; date: string | null; boughtAt?: string | null }[];
};

export type XirrResult = {
  xirr: number | null;
  note: string | null;
  datedValue: number;
  missingValue: number;
  from: string | null;
  nDated: number;
  nMissing: number;
};

function solve(flows: { t: number; v: number }[]): { rate: number | null; note: string | null } {
  if (flows.length < 2) return { rate: null, note: "XIRR unavailable — not enough cash flows." };
  const sorted = [...flows].sort((a, b) => a.t - b.t);
  const t0 = sorted[0].t;
  const yr = (t: number) => (t - t0) / (365.25 * 86400 * 1000);
  const npv = (r: number) => sorted.reduce((s, f) => s + f.v / Math.pow(1 + r, yr(f.t)), 0);
  const pos = sorted.some((f) => f.v > 0);
  const neg = sorted.some((f) => f.v < 0);
  if (!pos || !neg) return { rate: null, note: "XIRR unavailable — cash flows do not change sign." };

  const bisect = (lo0: number, hi0: number): number | null => {
    let lo = lo0;
    let hi = hi0;
    let flo = npv(lo);
    let fhi = npv(hi);
    if (!Number.isFinite(flo) || !Number.isFinite(fhi) || (flo !== 0 && fhi !== 0 && Math.sign(flo) === Math.sign(fhi))) return null;
    if (flo === 0) return lo;
    if (fhi === 0) return hi;
    for (let i = 0; i < 100; i++) {
      const mid = (lo + hi) / 2;
      const fm = npv(mid);
      if (!Number.isFinite(fm)) return null;
      if (Math.abs(fm) < 1e-7 || hi - lo < 1e-10) return mid;
      if (Math.sign(flo) !== Math.sign(fm)) {
        hi = mid;
        fhi = fm;
      } else {
        lo = mid;
        flo = fm;
      }
    }
    return (lo + hi) / 2;
  };

  // Non-conventional flows (buy, sell, buy again, terminal value) can have
  // multiple valid IRRs. Search in log(1+r) space to resolve low and high rates
  // more evenly, then bracket every sign-changing root rather than trusting
  // Newton's initial guess to find only one.
  const MIN_RATE = -0.9;
  const MAX_RATE = 10;
  const steps = 2048;
  const minLog = Math.log(1 + MIN_RATE);
  const maxLog = Math.log(1 + MAX_RATE);
  const roots: number[] = [];
  let previousRate = MIN_RATE;
  let previousNpv = npv(previousRate);
  for (let i = 1; i <= steps; i++) {
    const rate = Math.exp(minLog + ((maxLog - minLog) * i) / steps) - 1;
    const value = npv(rate);
    if (Number.isFinite(value) && Number.isFinite(previousNpv)) {
      if (value === 0) roots.push(rate);
      else if (previousNpv === 0) roots.push(previousRate);
      else if (Math.sign(previousNpv) !== Math.sign(value)) {
        const root = bisect(previousRate, rate);
        if (root != null) roots.push(root);
      }
    }
    previousRate = rate;
    previousNpv = value;
  }
  const uniqueRoots = roots.sort((x, y) => x - y).filter((root, index, all) => index === 0 || Math.abs(root - all[index - 1]) > 1e-4);
  if (uniqueRoots.length > 1) return { rate: null, note: "XIRR ambiguous / multiple solutions." };
  const pick = uniqueRoots[0] ?? null;
  if (pick == null || !Number.isFinite(pick)) return { rate: null, note: "XIRR unavailable — no root in range." };
  return { rate: pick * 100, note: null };
}

/** Annualised XIRR from dated cash flows (negative = money out). Null if there is no sign change or the root is ambiguous. */
export function xirrFromFlows(flows: { t: number; v: number }[]): number | null {
  return solve(flows).rate;
}

export function bookXirr(lines: XirrLine[], datedOnly: boolean, asOf = Date.now()): XirrResult {
  let datedValue = 0;
  let missingValue = 0;
  let nDated = 0;
  let nMissing = 0;
  const flows: { t: number; v: number }[] = [];
  let from: string | null = null;
  for (const l of lines) {
    const parts =
      l.lots && l.lots.length
        ? l.lots.map((lot) => ({
            date: lot.date,
            boughtAt: lot.boughtAt || lot.date,
            qty: lot.qty,
            avg: lot.avg,
            px: l.px,
            value: lot.qty * (l.px || 0),
          }))
        : [l];
    for (const p of parts) {
      const val = p.value || p.qty * (p.px || 0);
      const when = p.boughtAt || p.date;
      if (when && p.avg != null && p.avg > 0 && p.qty > 0) {
        const t = Date.parse(when);
        if (Number.isFinite(t)) {
          datedValue += val;
          nDated += 1;
          flows.push({ t, v: -(p.avg * p.qty) });
          const day = when.slice(0, 10);
          if (!from || day < from) from = day;
          continue;
        }
      }
      missingValue += val;
      nMissing += 1;
    }
  }
  if (datedOnly) {
    /* exclude undated from terminal value */
  } else if (nMissing && !datedOnly) {
    /* still only XIRR on dated cashflows */
  }
  if (flows.length && datedValue > 0) {
    flows.push({ t: asOf, v: datedValue });
  }
  const solved = solve(flows);
  return {
    xirr: solved.rate,
    note: solved.note,
    datedValue,
    missingValue,
    from,
    nDated,
    nMissing,
  };
}
