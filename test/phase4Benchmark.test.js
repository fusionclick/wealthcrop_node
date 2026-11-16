// QA I48 — the portfolio is measured against a composite of its funds' own benchmarks,
// weighted by current value, not against a fixed Nifty 50.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { blendSeries, compositeBenchmark } = require("../src/mf/portfolioMetrics");

const DAY = 86400;
const T0 = Date.parse("2025-01-01T00:00:00Z") / 1000;
const line = (navs) => navs.map((nav, i) => ({ timestamp: T0 + i * DAY, nav }));

const INDEX = {
  "Nifty 500": line([100, 110, 121]), // +10% a day
  "Nifty Midcap 150": line([100, 100, 100]), // flat
};
const bench = async (name) => (INDEX[name] ? { label: name, series: INDEX[name], isPriceIndex: true } : null);

describe("compositeBenchmark", () => {
  it("weights each fund's benchmark by current value, and moves when the mix moves", async () => {
    const flexi = { name: "Flexi Fund", category: "Flexi Cap", value: 75 };
    const mid = { name: "Mid Fund", category: "Mid Cap", value: 25 };

    const a = await compositeBenchmark([flexi, mid], bench);
    assert.deepEqual(a.components.map((c) => [c.benchmark, c.weight]), [["Nifty 500", 75], ["Nifty Midcap 150", 25]]);
    // Rebalanced daily: 0.75 × 1.10 + 0.25 × 1.00 = 1.075 each day.
    assert.deepEqual(a.series.map((p) => p.nav), [100, 107.5, 115.5625]);
    assert.equal(a.coveragePct, 100);

    const b = await compositeBenchmark([{ ...flexi, value: 25 }, { ...mid, value: 75 }], bench);
    assert.deepEqual(b.components.map((c) => [c.benchmark, c.weight]), [["Nifty Midcap 150", 75], ["Nifty 500", 25]]);
    assert.notDeepEqual(b.series, a.series, "a different mix is a different benchmark");
  });

  it("leaves out a fund with no index series, says so, and re-weights the rest", async () => {
    const res = await compositeBenchmark(
      [
        { name: "Flexi Fund", category: "Flexi Cap", value: 60 },
        { name: "Liquid Fund", category: "Liquid", value: 40 },
      ],
      bench
    );
    assert.deepEqual(res.components.map((c) => [c.benchmark, c.weight]), [["Nifty 500", 100]]);
    assert.equal(res.coveragePct, 60);
    assert.deepEqual(res.uncovered, ["Liquid Fund"]);
  });

  it("is null when no fund has a series, so the caller can fall back", async () => {
    assert.equal(await compositeBenchmark([{ name: "Gilt Fund", category: "Gilt", value: 10 }], bench), null);
    assert.equal(await compositeBenchmark([{ name: "Flexi Fund", category: "Flexi Cap", value: 10 }], async () => null), null);
  });
});

describe("blendSeries", () => {
  it("starts when every index has a close and carries one across its holiday", () => {
    const a = line([100, 110, 121, 133.1]);
    const b = [{ timestamp: T0 + DAY, nav: 50 }, { timestamp: T0 + 3 * DAY, nav: 50 }]; // no close on day 2
    const out = blendSeries([{ weight: 0.5, series: a }, { weight: 0.5, series: b }]);
    assert.equal(out[0].timestamp, T0 + DAY);
    assert.deepEqual(out.map((p) => p.nav), [100, 105, 110.25]);
  });
});
