// Orders placed on NSE reach their final state through orders:poll. NSE has no test server, so
// every reply here is stubbed, in the field names of NSEMF_API_Details v1.9.8.
const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const { configData } = require("../src/config");
const c = require("../src/controllers/StarMFController");
const { NseError } = require("../src/mf/nse");
const { nseUpdates } = require("../src/mf/nseStatus");

const NOW = Date.parse("2027-01-01T06:00:00Z");
const ID = 463600000001;
const order = (id = ID, placed_on = "2026-12-31") => ({ id, status: "pending", units: null, nav: null, isin: "", folio: "", terminal: "NSE", placed_on });
const statement = (over = {}) => ({ orderno: String(ID), clientcode: "UCC1", isin: "INF204K01HY3", foliono: "F123", allottednav: "10.0000", allottedqty: "500.000", validflag: "Y", remarks: "-", ...over });
const status = (order_status, order_remark, over = {}) => ({ order_id: String(ID), client_code: "UCC1", order_status, order_remark, ...over });

async function run(rows, { stored = [order()], ...opts } = {}) {
  const sent = [];
  const post = async (path, body) => {
    const report = path.split("/").pop();
    sent.push({ report, ...body });
    if (rows instanceof Error) throw rows;
    return { response_status: "S", report_data: rows[report] || [] };
  };
  const out = await nseUpdates([{ ucc: "UCC1", stored }], { post, now: NOW, ...opts });
  return { updates: out[0]?.updates || [], sent };
}

test("an allotment completes the order with its units, NAV and folio", async () => {
  const { updates, sent } = await run({ ALLOTMENT_STATEMENT: [statement()] });
  assert.deepEqual(updates, [{ bse_order_id: ID, state: "completed", terminal: "NSE", bse_status: "ALLOTTED", remarks: "", allotted_units: 500, allotment_nav: 10, scheme_isin: "INF204K01HY3", folio: "F123" }]);
  assert.deepEqual(sent.map((r) => r.report), ["ALLOTMENT_STATEMENT"]);
  assert.deepEqual([sent[0].from_date, sent[0].to_date, sent[0].order_ids], ["03-12-2026", "01-01-2027", String(ID)]);
});

test("a processed redemption completes; a blank folio is not recorded", async () => {
  const { updates } = await run({ REDEMPTION_STATEMENT: [statement({ foliono: "-" })] });
  assert.equal(updates[0].state, "completed");
  assert.equal(updates[0].allotted_units, 500);
  assert.equal("folio" in updates[0], false);
});

test("INVALID is rejected with NSE's reason, or cancelled when the reason says so", async () => {
  const no = await run({ ORDER_STATUS: [status("INVALID", "FUNDS NOT RECEIVED BY NSE")] });
  assert.equal(no.updates[0].state, "rejected");
  assert.equal(no.updates[0].remarks, "FUNDS NOT RECEIVED BY the exchange");
  const cancelled = await run({ ORDER_STATUS: [status("INVALID", "ORDER CANCELLED BY CLIENT")] });
  assert.equal(cancelled.updates[0].state, "cancelled");
});

test("anything short of a clear final answer stays pending", async () => {
  for (const [word, remark] of [["VALID", "PAYMENT CONFIRMATION PENDING"], ["VALID", "PROVISIONAL ORDER"], ["VALID", "ALLOTMENT DONE"], ["VALID", "REJECTED"], ["INVALID", "ALLOTMENT DONE"], ["SOMETHING NEW", "REJECTED"], ["", ""]]) {
    assert.deepEqual((await run({ ORDER_STATUS: [status(word, remark)] })).updates, [], `${word} / ${remark}`);
  }
  for (const over of [{ validflag: "N" }, { allottedqty: " " }, { allottednav: "0" }]) {
    assert.deepEqual((await run({ ALLOTMENT_STATEMENT: [statement(over)] })).updates, [], JSON.stringify(over));
  }
  assert.deepEqual((await run({ ALLOTMENT_STATEMENT: [statement(), statement({ allottedqty: "9" })] })).updates, [], "rows that disagree");
});

test("another client's row, or another order's, settles nothing", async () => {
  assert.deepEqual((await run({ ALLOTMENT_STATEMENT: [statement({ clientcode: "UCC2" })] })).updates, []);
  assert.deepEqual((await run({ ALLOTMENT_STATEMENT: [statement({ orderno: `${ID}0` })] })).updates, []);
  assert.deepEqual((await run({ ORDER_STATUS: [status("INVALID", "X", { client_code: "UCC2" })] })).updates, []);
});

test("an order older than 7 days is asked about in its own 7-day range and still resolves", async () => {
  const { updates, sent } = await run({ ORDER_STATUS: [status("INVALID", "RTA REJECTED")] }, { stored: [order(ID, "2026-12-10"), order(ID + 1)] });
  assert.equal(updates[0].state, "rejected");
  assert.deepEqual(sent.filter((r) => r.report === "ORDER_STATUS").map((r) => [r.from_date, r.to_date, r.order_ids]), [
    ["2026-12-10", "2026-12-16", String(ID)],
    ["2026-12-31", "2027-01-01", String(ID + 1)],
  ]);
});

test("at most 50 ids a call, and an unreachable NSE is asked once", async () => {
  const stored = Array.from({ length: 120 }, (_, i) => order(ID + i));
  const { sent } = await run({}, { stored });
  assert.equal(sent.length, 9);
  assert.ok(sent.every((r) => r.order_ids.split(",").length <= 50));
  assert.equal((await run(new NseError("NSE unreachable"), { stored })).sent.length, 1);
  assert.equal((await run(new NseError("No record found", { status: 200, body: {} }))).sent.length, 3);
});

/** The real endpoint: BSE's list stubbed on the controller, NSE's replies at axios. */
async function poll({ nseReply, configured = true, bse } = {}) {
  const ENV = ["NSE_LOGIN_ID", "NSE_MEMBER_CODE", "NSE_MEMBER_KEY", "NSE_API_SECRET"];
  const old = ENV.map((k) => process.env[k]);
  const keep = { post: axios.post, base: configData.baseUrl };
  ENV.forEach((k) => (configured ? (process.env[k] = "x") : delete process.env[k]));
  configData.baseUrl = "https://bse.example.org";
  const asked = { bse: 0, nse: 0 };
  c.bseOrderList = async () => (asked.bse++, bse ? bse() : [{ id: 601, status: "ALLOTTED", units: 5, nav: 20 }, { id: ID, status: "REJECTED" }]);
  axios.post = async (url, body) => {
    asked.nse++;
    assert.ok(!body.order_ids.includes("601"), "a BSE id must never be looked up at NSE");
    return nseReply(url);
  };
  try {
    const orders = [{ id: 601, status: "pending", terminal: null }, { ...order(), placed_on: undefined }];
    const body = await new Promise((resolve, reject) => c.pollOrderStatus({ body: { items: [{ ucc: "UCC1", orders }] } }, { json: resolve }).catch(reject));
    return { asked, states: Object.fromEntries(body.data.updates.flatMap((u) => u.updates).map((u) => [u.bse_order_id, u.state])) };
  } finally {
    delete c.bseOrderList;
    axios.post = keep.post;
    configData.baseUrl = keep.base;
    ENV.forEach((k, i) => (old[i] === undefined ? delete process.env[k] : (process.env[k] = old[i])));
  }
}
const allottedReply = async (url) => ({ status: 200, data: JSON.stringify({ response_status: "S", report_data: /ALLOTMENT/.test(url) ? [statement()] : [] }) });

test("each order is settled only by the exchange that took it", async () => {
  // BSE's list carries a REJECTED row under the NSE order's id: it must not be believed.
  assert.deepEqual((await poll({ nseReply: allottedReply })).states, { 601: "completed", [ID]: "completed" });
});

test("NSE down keeps BSE's updates, and BSE failing keeps NSE's", async () => {
  assert.deepEqual((await poll({ nseReply: async () => { throw new Error("ECONNRESET"); } })).states, { 601: "completed" });
  assert.deepEqual((await poll({ nseReply: allottedReply, bse: () => { throw new Error("down"); } })).states, { [ID]: "completed" });
});

test("NSE not configured: its orders are skipped, BSE's still settle", async () => {
  const { states, asked } = await poll({ configured: false });
  assert.deepEqual(states, { 601: "completed" });
  assert.deepEqual(asked, { bse: 1, nse: 0 });
});
