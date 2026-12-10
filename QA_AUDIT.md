# Kosh QA Audit — 30 November 2026

## Scope
Static review of GitHub `main` and a dedicated audit branch. No production deployment, database, secrets, or user data was accessed or changed. This is not a claim that every feature has passed end-to-end QA.

## Verified fixes on this branch
1. **Holding relative performance:** `vs Nifty` / `vs Sector` now compares the holding's market-price return with the benchmark return over identical common sessions and endpoints, capped at the as-of date. It no longer uses unrealized P&L % (which can reflect broker cost basis/lot accounting) as a proxy for market return.
2. **YTD baseline:** when the series contains the prior year-end observation, YTD now uses that prior close, so it includes the first trading session's move. If history starts within the current year, it falls back to the first in-year observation.
3. **Daily P&L guardrail disclosure:** the metric description now matches the code: moves above 25% are retained and flagged for review (not silently ignored). Tests cover both large moves and invalid input.
4. **XIRR root ambiguity:** the solver now scans a bounded rate range in log(1+r) space and brackets sign-changing roots. If multiple valid roots are found, it returns an ambiguity note instead of selecting a root based on an arbitrary Newton starting point.
5. **Trade Path oversells:** sells that exceed reconstructed earlier holdings no longer silently discard the unmatched quantity. Path now exposes an oversell diagnostic and the UI shows a visible warning with symbol/date/unmatched quantity; it does not invent short positions.
6. **Import file-size protection:** holdings/trade imports reject files above 15 MB before reading bytes, preventing oversized spreadsheet/CSV uploads from consuming excessive browser memory.
7. **RRG calendar validation:** imported and aligned RRG dates now require valid ISO calendar dates (not merely a `YYYY-MM-DD` shape), so impossible dates such as 2024-02-30 are rejected while valid leap days are retained. Regression tests were added for alignment and date parsing.
8. **Historical RRG date input:** the API now rejects malformed or impossible `asOf` dates with a clear 400 response rather than silently ignoring malformed values or calculating against an impossible date.
9. **RRG series-quality reporting:** direct series assessment now records impossible calendar dates and excludes them from the observed span; regression coverage added.
10. **Responsive RRG chart interaction:** pointer-to-data conversion now uses the SVG screen transform, rejects clicks/wheel events outside the plot area, and clears drag state on pointer cancellation, avoiding incorrect mapping or stuck interactions across viewport aspect ratios.

Regression tests were added for the calculation, import, and date-validation changes. The SVG interaction changes are statically reviewed only; browser interaction testing remains pending.

## Important methodology notes (not automatically defects)
- **Portfolio historical chart:** `buildMixPath` is explicitly a *current-mix* reconstruction using today's weights applied to each name's historical returns. It is not the user's actual historical portfolio performance and must not be confused with the dated trade-book `Path` reconstruction.
- **RRG:** Kosh's calculation is explicitly RRG-inspired (WMA-based RS-Ratio and RS-Momentum), not the proprietary JdK RS-Ratio formula. The UI should keep this distinction clear.
- **Risk metrics:** the code uses a hard-coded 6.5% risk-free rate and 252-session annualization. These are methodology choices; the displayed methodology should disclose them. Arithmetic annualization is an approximation, not CAGR.
- **Data limitations:** Yahoo Finance is the market-data provider in the reviewed code. Timestamp/freshness logic avoids calling unverified or stale prints live, but this is not a licensed exchange feed guarantee.
- **Trade-path prices:** code comments and UI indicate historical closing-price fills are fallbacks when actual execution prices are missing. These should remain visibly distinguished from execution data.

## Review items requiring further QA
- Full transaction parsing/import edge cases across broker formats; particularly ambiguous date formats, duplicate fills, partial sells, split/bonus adjustments, and missing cost basis. Oversell reporting and import size limits are covered, but broker-specific oversell/short semantics still need validation.
- XIRR/TWR against independent hand-calculated examples for multi-lot, partial-sale, dividend/cash-flow, and zero/negative cash-flow edge cases. XIRR root search is bounded to −90% through +1000% and can miss tangent roots or roots outside that interval.
- Benchmark alignment and risk statistics (beta, alpha, Sharpe, Sortino, volatility, max drawdown, information ratio) against an independent spreadsheet/reference implementation, including insufficient history and missing sessions.
- Screener indicator definitions and look-ahead/retest/VCP edge cases.
- RRG common-date alignment, duplicate/invalid data rejection, parameter validation, and quadrant boundaries.
- RRG dataset coverage and freshness: previously identified stale histories, corporate-action/symbol-change/delisted handling, missing legally sourced sector-index coverage, and point-in-time membership remain a separate data audit. Commercial publication permission for the third-party index archive is not yet documented in-repo.
- Deployment packaging: verify compressed RRG histories are included in the deployed runtime and resolve the previously reported publish-size limit; this was not tested here.
- OHLC resampling/session boundaries/time-zone/DST and chart-indicator consistency.
- **API access controls:** cost-bearing POST routes `/api/note`, `/api/ingest`, `/api/rrg`, and `/api/market-flows` do not visibly enforce the shared session middleware. `/api/note` and `/api/ingest` have per-instance in-memory IP limits, but `/api/rrg` and `/api/market-flows` AI calls do not show route-level throttling; `/api/note` also lacks a request-body size cap. `/api/flows-refresh` has a per-instance 15-second gate but joins/awaits the refresh on each request, so it is not an access-control boundary. Confirm deployment/platform gating and add route-level controls before treating these endpoints as safe against unauthenticated cost abuse. Public market-data GET endpoints are expected to be public.
- **Dependency security:** npm audit reports 17 vulnerabilities (2 low, 8 moderate, 6 high, 1 critical). The critical finding is in `better-auth` (the audit suggests 1.7.29, outside the current `~1.6.30` range); other high findings include `brace-expansion`, `fast-uri`, `source-map-js`, `vite`, `zod`, and `xlsx`. SheetJS `xlsx` reports prototype-pollution and ReDoS advisories with no fix available. Do not run blind `npm audit fix --force`; auth-library upgrades and XLSX replacement require compatibility/security review.
- **RRG store read validation:** `loadSeries` trusts parsed static JSON shape beyond symbol matching; malformed row schema, duplicate dates, invalid dates/closes, or non-array `rows` could make a stored series fail or propagate bad values. Add defensive validation at read time (without silently repairing price data).
- API rate limiting, error handling, caching, input validation, and auth/privacy review.
- UI/browser QA for responsive layout, animations, keyboard interaction, loading/empty/error states, and chart rendering.

## Verification limitations
Workflow run `46343237511` (commit `f626775`) passed TypeScript, 195 script tests, 756 domain tests, lint (0 errors, 49 warnings), and production build. The dependency audit reports 17 vulnerabilities (2 low, 8 moderate, 6 high, 1 critical); it is non-blocking, so the workflow concluded successfully. A browser session against the deployed Grok site is still unavailable; no live-site visual, interaction, or deployment test was performed.

## Branch
`qa/audit-and-fixes-2026-11`


## Build/version identification
A discreet fixed-corner build stamp is rendered globally. It shows a build-time IST timestamp and a version derived from that timestamp; the short commit identifier is populated from common CI commit environment variables when available, otherwise it displays `local`. Hover/tap the stamp for the full timestamp and metadata. This helps confirm a fresh sync/build in Grok, but the timestamp alone identifies the build time, not the exact source commit when the platform does not expose a commit SHA.
