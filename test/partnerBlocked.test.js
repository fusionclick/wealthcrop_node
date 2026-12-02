// Hierarchy rule 2 (QA A6) — an investor whose partner is not KYD compliant (Laravel sets
// investor.orders_blocked) may not put money in, but can always take it out.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const controller = require("../src/controllers/StarMFController");

const req = (orders_blocked) => ({ investor: { orders_blocked }, body: {} });

describe("partner KYD block in gateOrder", () => {
  it("a buy is refused while the partner is blocked", async () => {
    const out = await controller.gateOrder(req("KYD Compliant is No"), null);
    assert.equal(out.code, "partner_blocked");
    assert.equal(out.httpStatus, 403);
  });

  it("a redemption/SWP (suitability:false) is not stopped by the block", async () => {
    const out = await controller.gateOrder(req("KYD Compliant is No"), null, { suitability: false });
    assert.notEqual(out?.code, "partner_blocked");
  });

  it("an unblocked investor goes on to the usual gates", async () => {
    const out = await controller.gateOrder(req(null), null);
    assert.notEqual(out?.code, "partner_blocked");
  });
});
