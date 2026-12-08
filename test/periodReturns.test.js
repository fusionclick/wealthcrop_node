// 10Y / since-inception returns: AMFI history NAVs by date, then filter + rank on them.
const { test } = require("node:test");
const assert = require("node:assert");
const { parseNavHistory } = require("../src/mf/amfiNav");
const { query } = require("../src/mf/catalogue");
const { parseListQuery } = require("../src/mf/scheme");

test("history: each ISIN's last NAV on or before the date, both ISIN columns", () => {
  const text = [
    "Scheme Code;Scheme Name;Plan;Option;ISIN Div Payout/ISIN Growth;ISIN Div Reinvestment;Net Asset Value;Date",
    "1;A;;;INFA;INFB;10.5;05-Dec-2016",
    "1;A;;;INFA;INFB;10.7;06-Dec-2016",
    "1;A;;;INFA;INFB;11.0;08-Dec-2016",
    "2;C;;;INFC;-;N.A.;06-Dec-2016",
  ].join("\n");
  // 07-Dec was a holiday: the 06-Dec NAV, never the 08-Dec one after it.
  assert.deepEqual(parseNavHistory(text, "2016-12-07"), { INFA: 10.7, INFB: 10.7 });
});

test("10Y / INCEPTION filter and rank; unknown drops out", () => {
  const rows = [
    { name: "a", periodReturn: 8, returns: { "1Y": 50, inception: 20 } },
    { name: "b", periodReturn: 14, returns: { "1Y": 1, inception: 6 } },
    { name: "c", periodReturn: null, returns: { "1Y": 99 } },
  ];
  const r = query(rows, { returnPeriod: "10Y", minReturn: 5, sort: "returns_10y", order: "desc" });
  assert.deepEqual(r.lists.map((x) => x.name), ["b", "a"]);
  const i = query(rows, { returnPeriod: "INCEPTION", minReturn: 10, sort: "returns_inception", order: "desc" });
  assert.deepEqual(i.lists.map((x) => x.name), ["a"]);
  const all = query(rows, { returnPeriod: "inception", sort: "returns_inception", order: "desc" });
  assert.deepEqual(all.lists.map((x) => x.name), ["a", "b", "c"]);
  assert.equal(parseListQuery({ returnPeriod: "inception" }).returnPeriod, "INCEPTION");
});

test("a rebased NAV (face value ₹10 -> ₹1000) is not a return", () => {
  const { plausibleGrowth } = require("../src/mf/catalogue");
  // Live 10Y readings, 2026-12-08: Edelweiss Liquid x179, Navi Liquid x0.010 — rebased.
  assert.equal(plausibleGrowth(179, 10), false);
  assert.equal(plausibleGrowth(0.01, 10), false);
  // Real ones: Quant Small Cap x5.8 over 10Y, an IDCW gilt x0.74, COVID-year small cap x2.95.
  assert.equal(plausibleGrowth(5.8, 10), true);
  assert.equal(plausibleGrowth(0.74, 10), true);
  assert.equal(plausibleGrowth(2.95, 1), true);
});
