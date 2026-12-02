// QA I66 — "Pick Suitable for Me" runs the order gate's own suitability check, without an order.
const { it } = require("node:test");
const assert = require("node:assert/strict");
const ctrl = require("../src/controllers/StarMFController");

const res = () => ({ code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });

it("a moderate investor on a Very High risk small cap is told it does not match, with the levels allowed", async () => {
  ctrl.lookupScheme = async (code) => (code === "SC1" ? { scheme_bse_code: "SC1" } : null);
  ctrl.schemeWithRisk = async () => ({ scheme_bse_code: "SC1", category: "Equity", subType: "Small Cap", risk: "Very High" });
  const investor = { riskProfile: { profile: "moderate" } };

  const r = res();
  await ctrl.suitability({ body: { scheme_code: "SC1" }, investor }, r);
  assert.equal(r.body.data.ok, false);
  assert.match(r.body.data.code, /^risk_(level|category)_unsuitable$/);
  assert.equal(r.body.data.profile, "moderate");
  assert.deepEqual(r.body.data.allowed_risks, ["Low", "Low to Moderate", "Moderate", "Moderately High"]);

  ctrl.schemeWithRisk = async () => ({ scheme_bse_code: "SC1", category: "Equity", subType: "Large Cap", risk: "Moderately High" });
  const ok = res();
  await ctrl.suitability({ body: { scheme_code: "SC1" }, investor }, ok);
  assert.equal(ok.body.data.ok, true);

  const missing = res();
  await ctrl.suitability({ body: { scheme_code: "NOPE" }, investor }, missing);
  assert.equal(missing.code, 404);
});
