// End-to-end order path: HTTP request -> auth middleware -> validation -> UCC
// binding -> BSE payload. BSE and the Laravel investor lookup are stubbed, so this
// asserts exactly what our backend would send without placing a real order.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const UCC = "USRWC003";
const TOKEN = "Bearer test-token-0123456789abcdef";

// Stub Laravel /investor-data before the app reads config.
// One fixture, so a test that swaps it out and restores it cannot quietly drop a field.
const okInvestor = (over = {}) => ({
  status: true,
  data: {
    kyc: { ucc_code: UCC, kyc_status: "verified" },
    email: "a@b.com",
    phone: "9999999999",
    // Ticket 24: a purchase is now refused outright without a risk profile, so the
    // happy-path fixture carries one. The gate itself is exercised further down.
    riskProfile: { profile: "Aggressive", score: 82 },
    // Audit #42: a redemption now needs a verified PAN, so the happy path carries one. The
    // refusal is exercised in transactions.e2e.test.js.
    profile: { pan_verified: true },
    ...over,
  },
});
let investorResponse = okInvestor();
let investorStatus = 200;
let investorUserAgent = "";
// The caller's own orders as Laravel holds them (GET /bse/get-order) — what getOrder's
// ownership check reads.
let storedRows = [];
const authServer = http.createServer((req, res) => {
  investorUserAgent = req.headers["user-agent"] || "";
  if (req.url.includes("/bse/get-order")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ status: true, data: storedRows }));
  }
  res.writeHead(investorStatus, { "Content-Type": "application/json" });
  res.end(JSON.stringify(investorResponse));
});

let app, sent, bseResponse;

before(async () => {
  await new Promise((r) => authServer.listen(0, "127.0.0.1", r));
  process.env.LARAVEL_INVESTOR_URL = `http://127.0.0.1:${authServer.address().port}/investor-data`;

  const express = require("express");
  const rootRoute = require("../src/route/root-route/rootRoute");
  const controller = require("../src/controllers/StarMFController");

  controller.loginFunc = async () => ({ status: "success" });
  controller.accessToken = "stub-token";
  // Scheme the order references — the real BSE master shape, verified live against
  // starmfv2demo with fields:["ALL"].
  //
  // It used to be `min_lumpsum_amount: 5000, min_redemption_amount: 1000` at the top level,
  // and those two fields DO NOT EXIST in BSE's response. The minimum-amount guard read them,
  // always got undefined, and so never rejected anything — while this test passed, because
  // the fixture invented the fields the code was looking for. BSE nests its money rules
  // inside lumpsum[] / systematic[], one row per transaction type.
  const txnRow = (type, minAmt, cutoff = "14:30:00") => ({
    scheme_transaction_type: type,
    scheme_transaction_type_tag_name: type,
    scheme_transaction_cutoff_time: cutoff,
    scheme_transaction_effective_start_date: "2010-07-19T00:00:00",
    scheme_transaction_effective_end_date: "2037-12-31T00:00:00",
    scheme_transaction_mode_allowed: [{ scheme_transaction_mode_demat_physical_allowed: "Demat" }],
    scheme_transaction_single_details: {
      scheme_transaction_amt: {
        scheme_transaction_min_amt: minAmt,
        scheme_transaction_min_adtnl_amt: minAmt,
        scheme_transaction_max_amt: 100000000000,
        scheme_transaction_mult_amt: 1,
      },
      scheme_transaction_units: { scheme_transaction_min_unit: 0, scheme_transaction_max_unit: 0, scheme_transaction_mult_unit: 0 },
    },
  });
  controller.masterDataService.getSchemeMasterList = async () => ({
    data: {
      count: 1,
      lists: [
        {
          scheme_name: "SBI ESG GROWTH",
          scheme_isin: "INF200K01214",
          scheme_bse_code: "007G",
          purchase_allowed: "Y",
          scheme_status: "active",
          lumpsum: [txnRow("Purchase", 5000), txnRow("Redemption", 1000, "15:00:00")],
          systematic: [
            {
              scheme_transaction_type: "SIP",
              scheme_sxp_frequency: "Monthly",
              scheme_sxp_frequency_detail: { scheme_sxp_frequency_type: "dates", scheme_sxp_frequency_values: [1, 5, 10, 15, 20, 25] },
              scheme_transaction_allowed_options: { scheme_sxp_registration_allowed: true, scheme_sxp_paused: true, scheme_sxp_first_order_today_allowed: true },
              scheme_transaction_effective_start_date: "2015-12-04T00:00:00",
              scheme_transaction_effective_end_date: "2037-12-31T00:00:00",
              scheme_transaction_mode_allowed: [{ scheme_transaction_mode_demat_physical_allowed: "Demat" }],
              systematic_transaction_detail: [
                {
                  scheme_sxp_installment_numbers: { scheme_sxp_min_installments: 12, scheme_sxp_max_installments: 9999 },
                  scheme_transaction_amt: { scheme_transaction_min_amt: 500, scheme_transaction_max_amt: 999999999, scheme_transaction_mult_amt: 1 },
                },
              ],
            },
          ],
        },
        // Audit #46: a switch's destination must now exist on the master and be open for
        // purchase (it is the half of the switch that buys), so the fixture lists the 008G
        // the switch tests move into.
        {
          scheme_name: "SBI ESG DESTINATION GROWTH",
          scheme_isin: "INF200K01222",
          scheme_bse_code: "008G",
          scheme_status: "active",
          lumpsum: [txnRow("Purchase", 5000)],
        },
      ],
    },
  });
  // Demat details BSE holds against the UCC — stubbed like every other BSE call here,
  // otherwise the order path reaches out to the real gateway.
  controller.lookupDepository = async () => ({ depository: "C", dp_id: "12345678", client_id: "12345678" });
  // Stub the UCC read too — unstubbed it calls BSE and the suite takes 20s.
  controller.lookupUcc = async () => ({ is_client_demat: true, transaction_ready: [{ mode: "DEMAT", verified_status: "TRUE" }] });
  controller.trxnService.purchaseNewOrder = async (_t, payload) => {
    sent = payload;
    return bseResponse;
  };
  controller.trxnService.getAllXsp = async (_t, payload) => {
    sent = payload;
    return bseResponse;
  };

  app = express();
  app.use(express.json());
  app.use("/api", rootRoute);
});

after(() => authServer.close());

// Minimal request helper — Node 22 has global fetch.
let server, base;
async function boot() {
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}/api`;
}
async function post(path, body, token = TOKEN) {
  const headers = { "Content-Type": "application/json", "User-Agent": "WealthCropBrowser/1.0" };
  if (token) headers.Authorization = token;
  const r = await fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}

// Ticket 22: the acknowledgement rides with the order, per transaction.
// The full required set, read from the source of truth. Hardcoding it here is how this
// fixture went stale the moment the AMFI consent matrix added three more keys — and a stale
// fixture is EASIER to satisfy than production, which is how a gap reaches QA.
//
// Resolved lazily: requiring suitability at the top of the file pulls in config.js before
// `before()` has pointed LARAVEL_INVESTOR_URL at the local stub, and every request in this
// file then authenticates against the real production host.
const ACKS = () => require("../src/mf/suitability").REQUIRED_ACKS;
const buy = (over = {}, dataOver = {}) => ({
  data: {
    orders: [{ type: "p", scheme: "007G", amount: 5000, cur: "INR", mem_ord_ref_id: "REF1", ...over }],
    acknowledged: ACKS(),
    ...dataOver,
  },
});
// A redemption skips the SUITABILITY gate but still takes the disclaimer one (ticket 22
// names redemption), so it carries the acknowledgement like every other order.
const sell = (over = {}, dataOver = {}) => ({
  data: {
    orders: [{ type: "r", scheme: "007G", amount: 2000, folio: "F123", mem_ord_ref_id: "REF2", ...over }],
    acknowledged: ACKS(),
    ...dataOver,
  },
});
// A switch buys into dest_scheme, so it takes the same gates a purchase does.
const swap = (over = {}, dataOver = {}) => ({
  data: {
    orders: [
      { type: "sw", scheme: "007G", dest_scheme: "008G", folio: "F123", all_units: true, mem_ord_ref_id: "REF3", ...over },
    ],
    acknowledged: ACKS(),
    ...dataOver,
  },
});

describe("order path end to end", () => {
  before(async () => {
    await boot();
    bseResponse = { status: "success", data: { items: [{ id: "ORD1", mem_ord_ref_id: "REF1" }] } };
  });
  after(() => server.close());

  it("refuses a purchase of an admin-hidden scheme, but still allows redeeming it", async () => {
    const { resetHiddenCache } = require("../src/mf/hidden");
    resetHiddenCache({ codes: ["007G"] });
    sent = null;

    const blocked = await post("/purchaseNewOrder", buy());
    assert.equal(blocked.status, 403);
    assert.match(blocked.body.message, /not available for investment/);
    assert.equal(sent, null, "BSE must not be called for a hidden scheme");

    // Hiding a scheme must never trap units an investor already owns.
    const redeem = await post("/purchaseNewOrder", sell());
    assert.equal(redeem.status, 200);
    assert.equal(sent.data.orders[0].scheme, "007G");

    resetHiddenCache();
  });

  it("rejects an unauthenticated buy before touching BSE", async () => {
    sent = null;
    const r = await post("/purchaseNewOrder", buy(), null);
    assert.equal(r.status, 401);
    assert.equal(sent, null, "BSE must not be called without auth");
  });

  it("rejects a bad token", async () => {
    investorStatus = 401;
    investorResponse = { status: false };
    sent = null;
    const r = await post("/purchaseNewOrder", buy());
    assert.equal(r.status, 401);
    assert.equal(sent, null);
    investorStatus = 200;
    investorResponse = okInvestor();
  });

  it("places a buy and sends the right payload to BSE", async () => {
    sent = null;
    const r = await post("/purchaseNewOrder", buy());
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "success");
    assert.equal(r.body.data.items[0].id, "ORD1", "order id returned to the UI");

    const order = sent.data.orders[0];
    assert.equal(order.type, "p");
    assert.equal(order.scheme, "007G");
    assert.equal(order.amount, 5000);
    assert.equal(order.investor.ucc, UCC, "UCC comes from the verified investor");
    assert.equal(order.member, "91010");
    assert.equal(order.cur, "INR");
    assert.ok(order.mem_ord_ref_id, "carries a member order reference");
    assert.equal(order.phys_or_demat, "D", "BSE refuses P for a demat-only UCC");
    assert.deepEqual(order.depository_acct, { depository: "C", dp_id: "12345678", client_id: "12345678" });
  });

  it("forwards the browser fingerprint context to Laravel", async () => {
    const r = await post("/purchaseNewOrder", buy());
    assert.equal(r.status, 200);
    assert.equal(investorUserAgent, "WealthCropBrowser/1.0");
  });

  it("lists only the authenticated investor's SIPs with BSE's supported filters", async () => {
    bseResponse = {
      status: "success",
      data: {
        count: 2,
        lists: [
          { reg_no: "SIP1", ucc: UCC },
          { reg_no: "SIP2", ucc: "OTHER001" },
        ],
      },
    };
    sent = null;
    const r = await post("/getAllXsp", {
      data: {
        fields: ["ALL"],
        start: 0,
        length: 50,
        filter_param: { sxp_type: ["SIP"], ucc: [UCC] },
      },
    });

    assert.equal(r.status, 200);
    assert.equal(r.body.data.count, 1);
    assert.equal(r.body.data.lists.length, 1);
    assert.equal(r.body.data.lists[0].reg_no, "SIP1");
    // Ye assert pehle `{ sxp_type: "SIP", status: "active" }` maangta tha. Wo umeed
    // GALAT thi, test nahi — live BSE (whitelisted box, demo host) par har variant chala
    // kar dekha: `/sxp_list` `filter_param` mein koi bhi key ho to `invalid_json` deta
    // hai (sxp_type, status, ucc, member_code — sab), aur executeWithRetry usay 502 bana
    // deta tha. Khali `filter_param` hi wo shape hai jo success deta hai.
    assert.deepEqual(sent.data.filter_param, {});
    // search object ke tor par valid hai aur gateway par narrow karta hai; string bhejna
    // bhi invalid_json deta hai, is liye shape ka assert bhi zaroori hai.
    assert.deepEqual(sent.data.search, { value: UCC });
    // format/sort_by/sort_dir/is_compressed/freq BSE ko `field is invalid_json` dete
    // thay — koi bhi wapas aaye to ye assert tootega.
    for (const key of ["format", "sort_by", "sort_dir", "is_compressed"]) {
      assert.equal(sent.data[key], undefined, `${key} dobara nahi jana chahiye`);
    }
    assert.equal(sent.data.filter_param.freq, undefined);
    bseResponse = { status: "success", data: { items: [{ id: "ORD1" }] } };
  });

  it("overrides a spoofed UCC with the authenticated investor's", async () => {
    sent = null;
    const r = await post("/purchaseNewOrder", buy({ investor: { ucc: "ATTACKER1" } }));
    // The UCC guard runs before the order is built.
    assert.equal(r.status, 403, "mismatched UCC is refused");
    assert.equal(sent, null, "nothing reaches BSE");
  });

  it("enforces the scheme minimum", async () => {
    sent = null;
    const r = await post("/purchaseNewOrder", buy({ amount: 100 }));
    assert.equal(r.status, 400);
    assert.match(r.body.message, /Minimum investment/i);
    assert.equal(sent, null, "under-minimum order never reaches BSE");
  });

  it("rejects malformed buys", async () => {
    for (const [payload, why] of [
      [{ data: { orders: [] } }, "empty orders"],
      [buy({ amount: 0 }), "zero amount"],
      [buy({ amount: -500 }), "negative amount"],
      [buy({ scheme: "" }), "missing scheme"],
      [buy({ type: "x" }), "unknown type"],
    ]) {
      sent = null;
      const r = await post("/purchaseNewOrder", payload);
      assert.equal(r.status, 400, `should reject: ${why}`);
      assert.equal(sent, null, `must not reach BSE: ${why}`);
    }
  });

  it("places a sell (redemption) with folio", async () => {
    sent = null;
    const r = await post("/purchaseNewOrder", sell());
    assert.equal(r.status, 200);
    const order = sent.data.orders[0];
    assert.equal(order.type, "r");
    assert.equal(order.amount, 2000);
    assert.equal(order.folio, "F123");
    assert.equal(order.investor.ucc, UCC);
  });

  it("supports redeem-all and zeroes the amount", async () => {
    sent = null;
    const r = await post("/purchaseNewOrder", sell({ all_units: true, amount: 999 }));
    assert.equal(r.status, 200);
    assert.equal(sent.data.orders[0].all_units, true);
    assert.equal(sent.data.orders[0].amount, 0, "all_units redemption must not carry an amount");
  });

  it("rejects a sell without a folio and under the minimum", async () => {
    sent = null;
    let r = await post("/purchaseNewOrder", sell({ folio: "" }));
    assert.equal(r.status, 400);
    assert.match(r.body.message, /folio/i);
    assert.equal(sent, null);

    r = await post("/purchaseNewOrder", sell({ amount: 10 }));
    assert.equal(r.status, 400);
    assert.match(r.body.message, /Minimum redemption/i);
  });

  it("places a switch and carries the destination scheme to BSE", async () => {
    sent = null;
    const r = await post("/purchaseNewOrder", swap());
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "success");
    const order = sent.data.orders[0];
    assert.equal(order.type, "sw");
    assert.equal(order.scheme, "007G", "source scheme");
    assert.equal(order.dest_scheme, "008G", "destination must survive normalizeOrder");
    assert.equal(order.folio, "F123");
    assert.equal(order.all_units, true);
    assert.equal(order.amount, 0, "all_units switch must not carry an amount");
    assert.equal(order.investor.ucc, UCC);
    assert.equal(order.member, "91010");
    assert.equal(order.phys_or_demat, "D");
    assert.deepEqual(order.depository_acct, { depository: "C", dp_id: "12345678", client_id: "12345678" });
  });

  it("places a partial switch by amount", async () => {
    sent = null;
    const r = await post("/purchaseNewOrder", swap({ all_units: false, amount: 2000 }));
    assert.equal(r.status, 200);
    assert.equal(sent.data.orders[0].amount, 2000);
  });

  it("rejects malformed switches before BSE", async () => {
    for (const [payload, why, msg] of [
      [swap({ dest_scheme: "" }), "no destination", /destination/i],
      [swap({ folio: "" }), "no folio", /folio/i],
      [swap({ all_units: false, amount: 0 }), "no amount and not all units", /switch amount/i],
      [swap({ investor: { ucc: "ATTACKER1" } }), "spoofed ucc", null],
    ]) {
      sent = null;
      const r = await post("/purchaseNewOrder", payload);
      assert.ok(r.status === 400 || r.status === 403, `should reject: ${why}`);
      if (msg) assert.match(r.body.message, msg, `message for: ${why}`);
      assert.equal(sent, null, `must not reach BSE: ${why}`);
    }
  });

  it("surfaces a BSE rejection instead of reporting success", async () => {
    bseResponse = { status: "error", messages: [{ msg: "Scheme suspended" }] };
    const r = await post("/purchaseNewOrder", buy());
    assert.notEqual(r.body.status, "success", "a BSE error must not read as success");
    assert.equal(r.body.message, "Scheme suspended");
    bseResponse = { status: "success", data: { items: [{ id: "ORD1" }] } };
  });

  // Tickets 22 and 24. These rules lived only in the browser, so every one of these
  // requests used to reach BSE — which is precisely "direct API requests must not be able
  // to bypass risk restrictions".
  it("ticket 22: a purchase with no disclaimer acknowledgement never reaches BSE", async () => {
    sent = null;
    const r = await post("/purchaseNewOrder", buy({}, { acknowledged: undefined }));
    assert.equal(r.status, 403);
    assert.equal(r.body.code, "disclaimer_not_acknowledged");
    assert.deepEqual(r.body.required, ACKS());
    assert.equal(sent, null, "BSE was called for an unacknowledged order");
  });

  it("ticket 22: a partial acknowledgement is refused and names what is missing", async () => {
    sent = null;
    const [first, ...rest] = ACKS();
    const r = await post("/purchaseNewOrder", buy({}, { acknowledged: [first] }));
    assert.equal(r.status, 403);
    assert.deepEqual(r.body.required, rest);
    assert.equal(sent, null);
  });

  it("client 2026-12-09: an investor with no risk profile can buy (a self-selected order)", async () => {
    investorResponse = okInvestor({ riskProfile: null });
    sent = null;
    const r = await post("/purchaseNewOrder", buy());
    assert.notEqual(r.body.code, "risk_profile_missing");
    assert.ok(sent, "the order reached BSE");
    investorResponse = okInvestor();
  });

  it("ticket 24: a conservative investor is blocked from the fixture's equity fund", async () => {
    investorResponse = okInvestor({ riskProfile: { profile: "Conservative" } });
    sent = null;
    const r = await post("/purchaseNewOrder", buy());
    assert.equal(r.status, 403);
    assert.match(r.body.code, /risk_(level|category)_unsuitable/);
    assert.equal(sent, null);
    investorResponse = okInvestor();
  });

  it("ticket 24: a switch is gated on the fund it buys INTO, not the one it sells", async () => {
    // Otherwise type:"sw" is the way around the whole gate: sell a debt fund, land in a
    // small cap, never asked a question.
    investorResponse = okInvestor({ riskProfile: { profile: "Conservative" } });
    sent = null;
    const r = await post("/purchaseNewOrder", swap());
    assert.equal(r.status, 403);
    assert.match(r.body.code, /risk_(level|category)_unsuitable/);
    assert.equal(sent, null, "BSE was called for an ungated switch");
    investorResponse = okInvestor();
  });

  it("the suitability gate does not apply to a redemption", async () => {
    // Gating a sell would trap an investor in a fund their profile no longer permits.
    investorResponse = okInvestor({ riskProfile: null });
    sent = null;
    const r = await post("/purchaseNewOrder", sell());
    assert.equal(r.status, 200);
    assert.ok(sent, "a redemption must still reach BSE");
    investorResponse = okInvestor();
  });

  it("ticket 22: neither gate applies to a one-off redemption, even unacknowledged", async () => {
    // The exit has to work on the worst day. The disclaimer gate fails closed, so applying
    // it here would mean a /disclaimers outage locks the investor out of their own money.
    // The SWP carries ticket 22 instead — see the xspRegister suite.
    sent = null;
    const r = await post("/purchaseNewOrder", sell({}, { acknowledged: undefined }));
    assert.equal(r.status, 200);
    assert.ok(sent, "an unacknowledged redemption must still reach BSE");
  });

  it("ticket 22: the disclaimer text is served for the checkout screens", async () => {
    const r = await fetch(`${base}/disclaimers`);
    const body = await r.json();
    assert.equal(r.status, 200);
    assert.deepEqual(body.data.required, ACKS());
    for (const key of ACKS()) assert.ok(body.data.disclaimers[key], `no text for ${key}`);
    // §1.A.1 — the AMFI identity block every screen has to carry, served from one place.
    assert.ok("distributor" in body.data, "the distributor block is not served");
    assert.ok("commission_url" in body.data, "the commission-structure link is not served");
    assert.ok(body.data.consent_text_version, "consents cannot be versioned without this");
  });
});

// KYC verdict endpoint: Laravel calls this with the investor's bearer and writes
// kyc_status itself. Same harness — auth stub + BSE lookup stubbed on the controller.
describe("kyc bse-status end to end", () => {
  // Required inside the hook: the file-level before() must set LARAVEL_INVESTOR_URL
  // before the controller's config is first read.
  let controller, record;
  before(async () => {
    await boot();
    controller = require("../src/controllers/StarMFController");
    controller.lookupUcc = async (ucc) => (ucc === UCC ? record : null);
  });
  after(() => server.close());

  it("answers BSE's verdict for the authenticated investor's UCC", async () => {
    record = {
      ucc_status: "APPROVED",
      is_client_demat: true,
      transaction_ready: [{ mode: "DEMAT", verified_status: "FALSE", verification_failed_reason: "" }],
    };
    const r = await post("/kyc/bse-status", { ucc: UCC });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "success");
    assert.equal(r.body.data.ucc, UCC);
    assert.equal(r.body.data.ucc_status, "APPROVED");
    assert.equal(r.body.data.kyc_status, "verified");
    assert.deepEqual(r.body.data.reasons, []);
    assert.deepEqual(r.body.data.transaction_ready, record.transaction_ready);
    assert.ok(!Number.isNaN(Date.parse(r.body.data.checked_at)), "checked_at is an ISO timestamp");
  });

  it("is 502 when BSE has no record, so Laravel leaves kyc_status alone", async () => {
    record = null;
    const r = await post("/kyc/bse-status", { ucc: UCC });
    assert.equal(r.status, 502);
    assert.equal(r.body.status, "error");
    assert.match(r.body.message, /Could not read this UCC from the exchange/, "a down BSE and an unknown UCC are the same null — do not claim which");
  });

  it("refuses another investor's UCC before asking BSE", async () => {
    let asked = false;
    controller.lookupUcc = async () => {
      asked = true;
      return record;
    };
    const r = await post("/kyc/bse-status", { ucc: "ATTACKER1" });
    assert.equal(r.status, 403);
    assert.equal(asked, false, "requireMatchingUcc runs before the lookup");
  });

  it("rejects an unauthenticated call", async () => {
    const r = await post("/kyc/bse-status", { ucc: UCC }, null);
    assert.equal(r.status, 401);
  });

  // The client code is generated in the browser, so BSE's own record decides ownership:
  // claiming somebody else's APPROVED UCC must not verify this investor's KYC.
  it("refuses a UCC whose BSE record carries a different PAN", async () => {
    controller.lookupUcc = async () => ({
      ucc_status: "APPROVED",
      holder: [{ identifier: [{ identifier_type: "pan", identifier_number: "ZZZZZ9999Z" }] }],
    });
    investorResponse = okInvestor({ kyc: { ucc_code: UCC }, profile: { pan_number: "ABCDE1234F" } });
    const r = await post("/kyc/bse-status", { ucc: UCC });
    assert.equal(r.status, 403);
    assert.match(r.body.message, /different PAN/i);
  });

  it("answers normally when the PANs agree", async () => {
    controller.lookupUcc = async () => ({
      ucc_status: "APPROVED",
      holder: [{ identifier: [{ identifier_type: "pan", identifier_number: "ABCDE1234F" }] }],
    });
    const r = await post("/kyc/bse-status", { ucc: UCC });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.kyc_status, "verified");
    investorResponse = okInvestor();
  });
});

// Audit #50 — any logged-in investor could read another investor's records: getOrder looked
// an order up by id alone, orderHistory / getClientPortfolio fell back to a UCC named in the
// body, and a set of unused UCC routes forwarded whatever they were sent to BSE.
describe("one investor cannot read another's records", () => {
  let controller;
  const bseCalls = [];
  before(async () => {
    await boot();
    controller = require("../src/controllers/StarMFController");
    controller.trxnService.getOrder = async (_t, payload) => {
      bseCalls.push(["getOrder", payload]);
      return { status: "success", data: { items: [{ id: payload?.data?.id, status: "ALLOTTED" }] } };
    };
    controller.trxnService.getAllOrders = async (_t, payload) => {
      bseCalls.push(["getAllOrders", payload]);
      return { status: "success", data: { lists: [] } };
    };
  });
  after(() => {
    storedRows = [];
    investorResponse = okInvestor();
    server.close();
  });

  it("answers an order lookup only for the caller's own order", async () => {
    storedRows = [{ bse_order_id: 5001, order_type: "purchase", inv_amo: 5000 }];
    bseCalls.length = 0;

    const mine = await post("/getOrder", { data: { id: 5001 } });
    assert.equal(mine.status, 200);
    assert.equal(bseCalls.length, 1);

    const theirs = await post("/getOrder", { data: { id: 7777 } });
    assert.equal(theirs.status, 404);
    assert.equal(bseCalls.length, 1, "BSE was asked about someone else's order");
  });

  it("never reads a book from a UCC the caller merely names", async () => {
    investorResponse = okInvestor({ kyc: { ucc_code: "", kyc_status: "pending" } });
    bseCalls.length = 0;
    for (const path of ["/orderHistory", "/getClientPortfolio"]) {
      const r = await post(path, { ucc: "VICTIM01", data: { ucc: "VICTIM01" } });
      assert.equal(r.status, 400, path);
    }
    assert.equal(bseCalls.length, 0, "a body-supplied UCC reached BSE");
    investorResponse = okInvestor();
  });

  it("the unused UCC and order-list routes are gone", async () => {
    for (const path of ["/getAllUcc", "/getparticularucc", "/deactivateUcc", "/createPhysicalUcc", "/getAllOrders"]) {
      const r = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { Authorization: TOKEN, "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(r.status, 404, path);
    }
  });
});
