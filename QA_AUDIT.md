# Kosh QA Audit — 30 November 2026

## Scope
Static review of GitHub `main` and a dedicated audit branch. No production deployment, database, secrets, or user data was accessed or changed. This is not a claim that every feature has passed end-to-end QA.

## Verified fixes on this branch
1. **Holding relative performance:** `vs Nifty` / `vs Sector` now compares the holding's market-price return with the benchmark return from the same buy-date observation window. It no longer uses unrealized P&L % (which can reflect broker cost basis/lot accounting) as a proxy for market return.
2. **YTD baseline:** when the series contains the prior year-end observation, YTD now uses that prior close, so it includes the first trading session's move. If history starts within the current year, it falls back to the first in-year observation.
3. **Daily P&L guardrail disclosure:** the metric description now matches the code: moves above 25% are retained and flagged for review (not silently ignored). Tests cover both large moves and invalid input.
4. **XIRR root ambiguity:** the solver now scans a bounded rate range in log(1+r) space and brackets sign-changing roots. If multiple valid roots are found, it returns an ambiguity note instead of selecting a root based on an arbitrary Newton starting point.
5. **Trade Path oversells:** sells that exceed reconstructed earlier holdings no longer silently discard the unmatched quantity. Path now exposes an oversell diagnostic and the UI shows a visible warning with symbol/date/unmatched quantity; it does not invent short positions.

Regression tests were added for all five changes.

## Important methodology notes (not automatically defects)
- **Portfolio historical chart:** `buildMixPath` is explicitly a *current-mix* reconstruction using today's weights applied to each name's historical returns. It is not the user's actual historical portfolio performance and must not be confused with the dated trade-book `Path` reconstruction.
- **RRG:** Kosh's calculation is explicitly RRG-inspired (WMA-based RS-Ratio and RS-Momentum), not the proprietary JdK RS-Ratio formula. The UI should keep this distinction clear.
- **Risk metrics:** the code uses a hard-coded 6.5% risk-free rate and 252-session annualization. These are methodology choices; the displayed methodology should disclose them. Arithmetic annualization is an approximation, not CAGR.
- **Data limitations:** Yahoo Finance is the market-data provider in the reviewed code. Timestamp/freshness logic avoids calling unverified or stale prints live, but this is not a licensed exchange feed guarantee.
- **Trade-path prices:** code comments and UI indicate historical closing-price fills are fallbacks when actual execution prices are missing. These should remain visibly distinguished from execution data.

## Review items requiring further QA
- Full transaction parsing/import edge cases across broker formats; particularly ambiguous date formats, duplicate fills, partial sells, split/bonus adjustments, and missing cost basis. Oversell reporting is now covered, but imported broker-specific oversell/short semantics still need validation.
- XIRR/TWR against independent hand-calculated examples for multi-lot, partial-sale, dividend/cash-flow, and zero/negative cash-flow edge cases. XIRR root search is bounded to −90% through +1000% and can miss tangent roots or roots outside that interval.
- Benchmark alignment and risk statistics (beta, alpha, Sharpe, Sortino, volatility, max drawdown, information ratio) against an independent spreadsheet/reference implementation, including insufficient history and missing sessions.
- Screener indicator definitions and look-ahead/retest/VCP edge cases.
- RRG common-date alignment, duplicate/invalid data rejection, parameter validation, and quadrant boundaries.
- OHLC resampling/session boundaries/time-zone/DST and chart-indicator consistency.
- **API access controls:** direct AI routes (`/api/note`, `/api/ingest`) use in-memory IP rate limits but do not visibly call the shared auth middleware in the route handlers. Confirm deployment auth/platform gating and assess route-level session checks before changing behavior. `/api/flows-refresh` also has an in-memory throttle and can trigger upstream refresh work. Public market-data endpoints are expected to be public, but cost-bearing endpoints need separate review.
- API rate limiting, error handling, caching, input validation, and auth/privacy review.
- UI/browser QA for responsive layout, animations, keyboard interaction, loading/empty/error states, and chart rendering.

## Verification limitations
The QA branch now has a GitHub Actions pipeline running TypeScript, script tests, domain/unit tests, lint, and a dependency audit. On the first completed run, TypeScript, script tests, domain tests, and lint all passed; the final status-report step initially failed because the workflow used `outcome` rather than `conclusion` for `continue-on-error` steps. That reporting bug has been corrected and a fresh run is in progress. The newly added regression tests ran within the passing domain-test suite. A browser session against the deployed Grok site is still unavailable; no live-site behavior or production build/deploy was tested. The latest branch also includes an added high-severity dependency audit and QA-run concurrency guard; results are pending.

## Branch
`qa/audit-and-fixes-2026-11`
