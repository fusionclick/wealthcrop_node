// 10Y / custom-period returns: AMFI history NAVs by date, then filter + rank on them.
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

test("10Y / CUSTOM filter and rank on periodReturn; unknown drops out", () => {
  const rows = [
    { name: "a", periodReturn: 8, returns: { "1Y": 50 } },
    { name: "b", periodReturn: 14, returns: { "1Y": 1 } },
    { name: "c", periodReturn: null, returns: { "1Y": 99 } },
  ];
  const r = query(rows, { returnPeriod: "10Y", minReturn: 5, sort: "returns_10y", order: "desc" });
  assert.deepEqual(r.lists.map((x) => x.name), ["b", "a"]);
  const c = query(rows, { returnPeriod: "CUSTOM", sort: "returns_custom", order: "desc" });
  assert.deepEqual(c.lists.map((x) => x.name), ["b", "a", "c"]);
});

test("custom dates: only YYYY-MM-DD gets through", () => {
  const q = parseListQuery({ returnPeriod: "custom", returnFrom: "2020-01-31", returnTo: "31/01/2024" });
  assert.equal(q.returnPeriod, "CUSTOM");
  assert.equal(q.returnFrom, "2020-01-31");
  assert.equal(q.returnTo, "");
});
