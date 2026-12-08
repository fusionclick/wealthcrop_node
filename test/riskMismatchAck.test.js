// Client 2026-12-08 — a fund above a COMPLETED risk profile is refused until the investor
// chooses "Skip & Continue" on the checkout's risk popup; that resend carries
// risk_mismatch_ack, goes through, and leaves a risk_mismatch row in the consent trail.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const controller = require("../src/controllers/StarMFController");
const { requiredAcks } = require("../src/mf/suitability");

const THEMATIC = { scheme_bse_code: "007-DR", risk: "Very High", category: "Equity", subType: "Equity • Sectoral / Thematic" };
const req = (profile, extra = {}) => ({
  investor: profile ? { riskProfile: { profile } } : {},
  headers: { authorization: "Bearer t" },
  body: { data: { acknowledged: requiredAcks(""), ...extra } },
});

describe("risk mismatch acknowledgement in gateOrder", () => {
  const sent = [];
  const saved = {};
  before(() => {
    saved.scheme = controller.schemeWithRisk;
    saved.post = axios.post;
    saved.get = axios.get;
    controller.schemeWithRisk = async () => THEMATIC;
    axios.post = async (_url, body) => { sent.push(...(body?.consents || [])); return { data: { status: true } }; };
    axios.get = async () => { throw new Error("offline"); };
  });
  after(() => {
    controller.schemeWithRisk = saved.scheme;
    axios.post = saved.post;
    axios.get = saved.get;
  });

  it("without the ack a moderate investor is refused, and told the fund's risk for the popup", async () => {
    const out = await controller.gateOrder(req("moderate"), {});
    assert.equal(out.code, "risk_category_unsuitable");
    assert.equal(out.risk, "Very High");
  });

  it("with the ack the order goes on, and the trail records risk_mismatch for that scheme", async () => {
    sent.length = 0;
    const out = await controller.gateOrder(req("moderate", { risk_mismatch_ack: true }), {});
    assert.equal(out, null);
    assert.deepEqual(sent.find((c) => c.type === "risk_mismatch")?.scheme_codes, ["007-DR"]);
  });

  it("client 2026-12-09: a missing risk profile goes through as a self-selected order, and the trail says so", async () => {
    sent.length = 0;
    const out = await controller.gateOrder(req(null), {});
    assert.equal(out, null);
    assert.deepEqual(sent.find((c) => c.type === "self_selected")?.scheme_codes, ["007-DR"]);
    assert.equal(sent.some((c) => c.type === "risk_mismatch"), false);
  });

  it("a Direct plan is still refused, profile or not", async () => {
    controller.schemeWithRisk = async () => ({ ...THEMATIC, plan: "direct" });
    const out = await controller.gateOrder(req(null), {});
    controller.schemeWithRisk = async () => THEMATIC;
    assert.equal(out.code, "direct_plan_not_offered");
  });
});
