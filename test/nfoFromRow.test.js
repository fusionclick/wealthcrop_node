// Client 2026-12-06 — NFOs read off BSE's scheme master (scheme_offer_status "NFO").
const test = require("node:test");
const assert = require("node:assert");
const { nfoFromRow } = require("../src/mf/scheme");

const row = (over = {}) => ({
  scheme_bse_code: "NFOX-GR",
  scheme_isin: "INF000X01AB1",
  name: "Example Flexi Cap Fund Regular Growth", // BSE sends `name`, not scheme_name (probed 2026-12-06)
  scheme_amc_name: "Example Mutual Fund",
  scheme_plan: "Regular",
  scheme_option: "Growth",
  scheme_category: "Equity",
  scheme_offer_status: "NFO",
  nfo_open_date: "2026-12-08T00:00:00Z",
  nfo_close_date: "2026-12-22T00:00:00Z",
  is_active: true,
  ...over,
});

test("an NFO row becomes the NFO page's card, dated by BSE's NFO dates", () => {
  const n = nfoFromRow(row());
  assert.equal(n.source, "bse");
  assert.equal(n.id, "bse:NFOX-GR");
  assert.equal(n.scheme_isin, "INF000X01AB1");
  assert.equal(n.open_date, "2026-12-08");
  assert.equal(n.close_date, "2026-12-22");
  assert.equal(n.amc, "Example Mutual Fund");
});

test("only listable NFOs: not open schemes, undated, Direct plans or IDCW variants", () => {
  assert.equal(nfoFromRow(row({ scheme_offer_status: "OPEN" })), null);
  assert.equal(nfoFromRow(row({ nfo_close_date: null })), null);
  assert.equal(nfoFromRow(row({ scheme_plan: "Direct", name: "Example Flexi Cap Fund Direct Growth" })), null);
  assert.equal(nfoFromRow(row({ scheme_option: "IDCW", name: "Example Flexi Cap Fund Regular IDCW Payout" })), null);
  assert.equal(nfoFromRow(row({ is_active: false })), null);
});
