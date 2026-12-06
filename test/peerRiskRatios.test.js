// Client 2026-12-06 — Sharpe and Alpha in the Peer Comparison table, every row on 3 years.
const test = require("node:test");
const assert = require("node:assert");
const { peerRiskRatios, ratiosFromSeries } = require("../src/mf/scheme");

const DAY = 86400;
const start = Date.UTC(2020, 0, 1) / 1000;
// Deterministic wobble so volatility is non-zero; the fund drifts up faster than the index.
const series = (n, drift) =>
  Array.from({ length: n }, (_, i) => ({ timestamp: start + i * DAY, nav: 100 * (1 + drift) ** i * (1 + 0.01 * Math.sin(i)) }));

test("a fund with 3+ years gets both numbers, measured on the last 3 years only", () => {
  const fund = series(1000, 0.0006);
  const bench = series(1000, 0.0003);
  const r = peerRiskRatios(fund, bench);
  assert.ok(Number.isFinite(r.sharpe));
  assert.ok(Number.isFinite(r.alpha));
  assert.equal(r.sharpe, ratiosFromSeries(fund.slice(-757), 756).sharpe, "same 3Y window, not all history");
});

test("a fund younger than 3 years gets nulls, never a shorter window labelled 3Y", () => {
  assert.deepEqual(peerRiskRatios(series(700, 0.0006), series(1000, 0.0003)), { sharpe: null, alpha: null });
});

test("no benchmark series: Sharpe still shows, Alpha does not", () => {
  const r = peerRiskRatios(series(1000, 0.0006), []);
  assert.ok(Number.isFinite(r.sharpe));
  assert.equal(r.alpha, null);
});

test("ratiosFromSeries keeps its 1-year default for every other caller", () => {
  const fund = series(1000, 0.0006);
  assert.equal(ratiosFromSeries(fund).window, 252);
});
