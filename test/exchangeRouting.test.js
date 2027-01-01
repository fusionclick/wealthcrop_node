// Client 2027-01-01 — Admin → Exchange Routing decides where a purchase goes. Both exchanges are
// stubbed: NSE has no test server, so nothing here may reach it.
const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const { configData } = require("../src/config");
require("../src/mf/kuvera").getEnrichment = async () => null; // its own HTTP client
const c = require("../src/controllers/StarMFController");
const n = require("../src/mf/nseOrders");
const routing = require("../src/mf/exchangeRouting");

const ISIN = "INF204K01HY3";
const MASTER = `SCHEME CODE|ISIN|AMC CODE|SCHEME NAME|PURCHASE ALLOWED|REDEMPTION ALLOWED\nNS1|${ISIN}|AMC|Test Fund|Y|Y`;
const NSE_FIRST = { primary: "nse", fallback: "bse", bse: true, nse: true };
const ENV = ["NSE_LOGIN_ID", "NSE_MEMBER_CODE", "NSE_MEMBER_KEY", "NSE_API_SECRET"];

/** Place one order (or ask for a payment link) and report which exchange was sent what. */
async function run(set, { type = "p", ucc = "ACTIVE", order = "TRXN SUCCESS", isin = ISIN, orders = [], pay = null, link = "", all = false, xsp = null, base = "https://bse.example.org", found = [], scheme = undefined, through = null } = {}) {
  const keep = { post: axios.post, get: axios.get, base: configData.baseUrl };
  const own = ["lookupScheme", "gateOrder", "lookupDepository", "handleTrxnRequest", "loginFunc", "heldRows"];
  const old = ENV.map((k) => process.env[k]);
  const mine = own.map((k) => [k, Object.hasOwn(c, k), c[k]]);
  ENV.forEach((k) => (process.env[k] = "x"));
  configData.baseUrl = base;
  n._reset();
  routing._set(set);
  const sent = [];
  const recorded = [];
  Object.assign(c, {
    lookupScheme: async () => scheme === null ? null : ({ scheme_bse_code: "B1", scheme_isin: isin, scheme_name: "Test Fund" }),
    gateOrder: async () => null,
    lookupDepository: async () => null,
    heldRows: async () => null,
    loginFunc: async () => ({ status: "error", message: "bse payment" }),
    handleTrxnRequest: async (_m, _b, res, _t, opts) => (sent.push(opts?.fallback ? "BSE, NSE backup" : "BSE"), res.json({ status: "success" })),
  });
  if (through) c.handleTrxnRequest = through;
  axios.get = async (url) => {
    if (/bse\/get-order/.test(url) && orders === "down") throw new Error("timeout");
    return { data: { data: /bse\/get-order/.test(url) ? orders : {} } };
  };
  axios.post = async (url, body) => {
    const name = url.split("/").pop();
    if (/bse\/order$/.test(url)) return recorded.push(body), { data: {} };
    if (name === "NORMAL") {
      sent.push("NSE");
      if (order === "lost") throw new Error("timeout");
      return { status: 200, data: JSON.stringify({ transaction_details: [{ trxn_status: order, trxn_order_id: "77", trxn_remark: "r" }] }) };
    }
    if (name === "ORDER_STATUS") return { status: 200, data: JSON.stringify({ report_data: found }) };
    if (name === "MASTER_DOWNLOAD") return { status: 200, data: MASTER };
    if (name === "GET_LINK") {
      if (link === "error") throw new Error("timeout");
      assert.deepEqual([body.productType, body.productRefId], ["RED", "77"]);
      return { status: 200, data: JSON.stringify({ firstHolderLink: link, errorMessage: "" }) };
    }
    if (name === "purchase_payment") return { status: 200, data: JSON.stringify({ short_url: "https://nse/pay" }) };
    if (name !== "CLIENT_DETAIL_REPORT") throw new Error(`unexpected call ${url}`);
    if (ucc === "down") throw new Error("timeout");
    return { status: 200, data: JSON.stringify({ report_data: ucc ? [{ client_code: "U1", ucc_status: ucc }] : [] }) };
  };
  const res = { code: 200 };
  res.status = (x) => ((res.code = x), res);
  res.json = (b) => ((res.body = b), res);
  const investor = { email: "a@b.in", phone: "9876543210", profile: { pan_number: "ABCPE1234F", pan_verified: true }, kyc: { ucc_code: "U1", kyc_status: "verified", status: "verified" }, kyc_status: "verified", bank_accounts: [{ account_number: "1", ifsc_code: "HDFC0000001" }] };
  const req = { headers: { authorization: "Bearer t" }, ucc: "U1", investor, body: xsp ? { data: xsp } : pay ? { data: { order_ids: pay } } : { data: { orders: [{ type, scheme: "B1", amount: 5000, all_units: all, folio: type === "p" ? "" : "F1", dest_scheme: type === "sw" ? "B9" : undefined, mem_ord_ref_id: "M1" }] } } };
  try {
    await (xsp ? c.xspRegister : pay ? c.getPaymentLink : c.purchaseNewOrder)(req, res);
  } finally {
    Object.assign(axios, { post: keep.post, get: keep.get });
    configData.baseUrl = keep.base;
    mine.forEach(([k, had, v]) => (had ? (c[k] = v) : delete c[k]));
    ENV.forEach((k, i) => (old[i] === undefined ? delete process.env[k] : (process.env[k] = old[i])));
    routing._set(null);
    n._reset();
  }
  return { ...res, sent, recorded };
}

test("the default is how the platform always ran: BSE, with NSE behind it", async () => {
  assert.deepEqual((await run(routing.DEFAULTS)).sent, ["BSE, NSE backup"]);
  assert.deepEqual(routing.normalise(undefined), routing.DEFAULTS);
  assert.deepEqual(routing.normalise({ primary: "mfu", fallback: "nse", bse: true, nse: true }), routing.DEFAULTS);
});

test("NSE primary: the purchase goes to NSE only, and is recorded as an NSE order", async () => {
  const r = await run(NSE_FIRST);
  assert.deepEqual(r.sent, ["NSE"]);
  assert.equal(r.body.exchange, "NSE");
  assert.equal(r.recorded.length, 1);
  assert.equal(r.recorded[0].terminal, "NSE");
  assert.equal(r.recorded[0].bse_order_id, "77");
});

test("NSE primary: BSE takes it when NSE certainly placed nothing", async () => {
  assert.deepEqual((await run(NSE_FIRST, { ucc: "" })).sent, ["BSE"], "no NSE account");
  assert.deepEqual((await run(NSE_FIRST, { ucc: "INACTIVE" })).sent, ["BSE"], "account waiting for approval");
  assert.deepEqual((await run(NSE_FIRST, { ucc: "down" })).sent, ["BSE"], "NSE not answering before the order");
  assert.deepEqual((await run(NSE_FIRST, { isin: "INF000000000" })).sent, ["BSE"], "scheme not on NSE");
});

test("NSE primary: never a second order after NSE was sent one", async () => {
  for (const order of ["lost", "TRXN FAILED"]) {
    const r = await run(NSE_FIRST, { order });
    assert.deepEqual(r.sent, ["NSE"], order);
    assert.equal(r.code, 502);
    assert.equal(r.recorded.length, 0);
  }
});

test("no fallback means no other exchange, and an exchange switched off gets no purchase", async () => {
  const alone = await run({ ...NSE_FIRST, fallback: "none" }, { ucc: "" });
  assert.deepEqual([alone.sent, alone.code], [[], 502]);
  assert.deepEqual((await run({ primary: "bse", fallback: "none", bse: true, nse: true })).sent, ["BSE"]);
  const off = await run({ primary: "bse", fallback: "none", bse: false, nse: false });
  assert.deepEqual([off.sent, off.code, off.body.code], [[], 503, "EXCHANGE_OFF"]);
});

test("a redemption always starts at BSE, whatever the setting", async () => {
  assert.deepEqual((await run(NSE_FIRST, { type: "r" })).sent, ["BSE, NSE backup"]);
  assert.deepEqual((await run({ primary: "nse", fallback: "none", bse: false, nse: true }, { type: "r" })).sent, ["BSE, NSE backup"]);
  assert.deepEqual((await run({ primary: "bse", fallback: "none", bse: true, nse: false }, { type: "r" })).sent, ["BSE"]);
});

test("payment follows the record when the screen does not name the exchange", async () => {
  const orders = [{ bse_order_id: 77, terminal: "NSE" }, { bse_order_id: 78, terminal: "NSE" }, { bse_order_id: 5, terminal: "BSE" }];
  assert.equal((await run(NSE_FIRST, { orders, pay: [77, 78] })).body.response.data.exch_pg_page_link, "https://nse/pay");
  assert.equal((await run(NSE_FIRST, { orders, pay: [5] })).body.message, "bse payment");
  assert.equal((await run(NSE_FIRST, { orders, pay: [77, 5] })).code, 409);
});

// ── Units are sold where they are held ───────────────────────────────────────────────────────
const held = (over = {}) => ({ bse_order_id: 1, terminal: "NSE", status: "completed", order_type: "purchase", scheme_name: "Test Fund", scheme_bse_code: "B1", scheme_isin: ISIN, folio: "F1", inv_amo: 10000, allotted_units: 100, created_at: "2026-12-01", ...over });
const sold = (over = {}) => held({ bse_order_id: 2, order_type: "redeem", inv_amo: 6000, allotted_units: 40, ...over });

test("units NSE holds are redeemed on NSE only, recorded there, with the approval link", async () => {
  for (const set of [routing.DEFAULTS, { primary: "bse", fallback: "none", bse: true, nse: false }]) {
    const r = await run(set, { type: "r", orders: [held()], link: "https://nse/approve" });
    assert.deepEqual(r.sent, ["NSE"], "no setting can block the exit");
    assert.equal(r.body.approval_link, "https://nse/approve");
    assert.deepEqual([r.recorded[0].terminal, r.recorded[0].order_type, r.recorded[0].inv_amo], ["NSE", "redeem", 5000]);
  }
  const all = await run(routing.DEFAULTS, { type: "r", all: true, orders: [held(), sold()] });
  assert.equal(all.recorded[0].inv_amo, 6000, "all units: what the 60 left cost");
});

test("no link, a link that is not https, or a link error never makes a placed redemption fail", async () => {
  for (const link of ["", "http://nse/approve", "error"]) {
    const r = await run(routing.DEFAULTS, { type: "r", orders: [held()], link });
    assert.deepEqual([r.code, r.body.status, r.body.approval_link], [200, "success", ""], link);
  }
});

test("a redemption NSE did not take is never sent to BSE", async () => {
  const lost = await run(routing.DEFAULTS, { type: "r", orders: [held()], order: "lost" });
  assert.deepEqual([lost.sent, lost.code], [["NSE"], 502]);
  assert.match(lost.body.message, /may still have been placed/);
  const no = await run(routing.DEFAULTS, { type: "r", orders: [held()], order: "TRXN FAILED" });
  assert.match(no.body.message, /did not accept/);
  const inactive = await run(routing.DEFAULTS, { type: "r", orders: [held()], ucc: "INACTIVE" });
  assert.deepEqual(inactive.sent, []);
  assert.match(inactive.body.message, /^No order was placed/);
  assert.doesNotMatch(inactive.body.message, /NSE|BSE/);
});

test("units BSE allotted go to BSE with no NSE backup; sold, pending and other folios are not NSE holdings", async () => {
  assert.deepEqual((await run(routing.DEFAULTS, { type: "r", orders: [held({ terminal: "BSE" })] })).sent, ["BSE"]);
  for (const orders of [[held(), sold({ allotted_units: 100 })], [held({ status: "pending", allotted_units: null })], [held({ folio: "F2" })]]) {
    assert.deepEqual((await run(routing.DEFAULTS, { type: "r", orders })).sent, ["BSE, NSE backup"]);
  }
});

test("a folio both exchanges hold, and a switch of NSE units, are refused before anything is sent", async () => {
  const two = await run(routing.DEFAULTS, { type: "r", orders: [held(), held({ bse_order_id: 3, terminal: "BSE" })] });
  assert.deepEqual([two.sent, two.code, two.body.code], [[], 409, "HELD_IN_TWO_PLACES"]);
  const sw = await run(routing.DEFAULTS, { type: "sw", orders: [held()] });
  assert.deepEqual([sw.sent, sw.code, sw.body.code], [[], 409, "NOT_AVAILABLE_FOR_HOLDING"]);
});

test("SWP and STP of NSE units are refused, never sent to BSE", async () => {
  for (const sxp_type of ["swp", "stp"]) {
    const r = await run(routing.DEFAULTS, { orders: [held()], xsp: { sxp_type, scheme: "B1", folio: "F1", amount: 500 } });
    assert.deepEqual([r.sent, r.code, r.body.code], [[], 409, "NOT_AVAILABLE_FOR_HOLDING"], sxp_type);
  }
});

/** getClientPortfolio with BSE's reply and Laravel's orders stubbed. */
async function portfolio(bse, orders) {
  const keep = { get: axios.get, post: axios.post, call: c.handleTrxnRequest, own: Object.hasOwn(c, "handleTrxnRequest") };
  axios.get = async (url) => ({ data: { data: /bse\/get-order/.test(url) ? orders : {} } });
  // The NAV store would log in to BSE.
  axios.post = async (url) => { throw new Error(`unexpected call ${url}`); };
  c.loginFunc = async () => ({ status: "error", message: "stub" });
  c.handleTrxnRequest = async (_m, _b, res) => (bse.status === "error" ? res.status(502).json(bse) : res.json(bse));
  const res = { code: 200 };
  res.status = (x) => ((res.code = x), res);
  res.json = (b) => ((res.body = b), res);
  try {
    await c.getClientPortfolio({ ucc: "U1", headers: { authorization: "Bearer t" }, body: {} }, res);
  } finally {
    Object.assign(axios, { get: keep.get, post: keep.post });
    delete c.loginFunc;
    if (keep.own) c.handleTrxnRequest = keep.call;
    else delete c.handleTrxnRequest;
  }
  return res;
}
const bseList = (...lists) => ({ status: "success", data: { lists } });

test("the portfolio shows NSE units beside BSE's, net of redemptions, once", async () => {
  const bseRow = { id: 9, scheme: "B2", src_scheme_name: "Other", folio_num: "F9", status: "ALLOTTED", trxn_type: "P", amount: 500, units: 5, nav: 100 };
  const orders = [held(), sold({ allotted_units: 50, inv_amo: 20000 }), held({ bse_order_id: 9, terminal: "BSE", scheme_bse_code: "B2", folio: "F9" }), held({ bse_order_id: 4, status: "pending", allotted_units: null })];
  const { data } = (await portfolio(bseList(bseRow), orders)).body;
  assert.deepEqual(data.holdings.map((h) => [h.scheme_bse_code, h.folio, h.units, h.inv_amo]), [["B2", "F9", 5, 500], ["B1", "F1", 50, 5000]]);
  assert.equal(data.pending, 1);
  assert.equal((await portfolio(bseList(), [held(), sold({ allotted_units: 100 })])).body.data.count, 0, "sold out");
});

test("a BSE failure still fails the portfolio, unless BSE says it has no such account", async () => {
  assert.equal((await portfolio({ status: "error", message: "down" }, [held()])).code, 502);
  const noAccount = { status: "error", message: "x", detail: { status: "error", messages: [{ errcode: "id_not_exist", field: "ucc" }] } };
  assert.equal((await portfolio(noAccount, [held()])).body.data.holdings[0].units, 100);
  assert.equal((await portfolio(noAccount, [held(), held({ bse_order_id: 5, terminal: "BSE" })])).code, 502);
  assert.equal((await portfolio(noAccount, [])).code, 502);
});

test("order history never reads an NSE order's state off a BSE row with the same id", async () => {
  const keep = { get: axios.get, post: axios.post, secret: process.env.ORDER_SYNC_SECRET };
  const posts = [];
  axios.get = async () => ({ data: { data: [held({ status: "pending" })] } });
  axios.post = async (url, body) => (posts.push(body), { data: {} });
  process.env.ORDER_SYNC_SECRET = "s";
  c.bseOrderList = async () => [{ id: 1, status: "REJECTED", scheme_name: "BSE fund", date: "2026-12-02" }];
  const res = { json: (b) => (res.body = b), status: () => res };
  try {
    await c.orderHistory({ ucc: "U1", headers: { authorization: "Bearer t" }, body: {} }, res);
  } finally {
    Object.assign(axios, { get: keep.get, post: keep.post });
    delete c.bseOrderList;
    if (keep.secret === undefined) delete process.env.ORDER_SYNC_SECRET;
    else process.env.ORDER_SYNC_SECRET = keep.secret;
  }
  assert.deepEqual(posts, []);
  assert.deepEqual(res.body.data.orders.map((o) => [o.scheme_name, o.status]), [["BSE fund", "REJECTED"], ["Test Fund", "pending"]]);
});

test("a purchase whose reply was lost says so, never that it was refused; found again, it is recorded", async () => {
  const lost = await run(NSE_FIRST, { order: "lost" });
  assert.match(lost.body.message, /may still have been placed, so please do not place it again/);
  assert.doesNotMatch(lost.body.message, /did not accept|NSE|BSE/);
  const row = { member_unique_id: "M1", client_code: "U1", order_id: "88", order_status: "VALID" };
  const found = await run(NSE_FIRST, { order: "lost", found: [row] });
  assert.deepEqual([found.code, found.sent, found.recorded.map((x) => [x.bse_order_id, x.terminal])], [200, ["NSE"], [["88", "NSE"]]]);
  assert.match((await run(NSE_FIRST, { order: "TRXN FAILED" })).body.message, /^The exchange did not accept the order/);
});

test("Laravel not answering: a redemption goes nowhere, a purchase is not held up", async () => {
  const r = await run(routing.DEFAULTS, { type: "r", orders: "down" });
  assert.deepEqual([r.sent, r.code], [[], 503]);
  assert.match(r.body.message, /try again/);
  assert.deepEqual((await run(routing.DEFAULTS, { orders: "down" })).sent, ["BSE, NSE backup"]);
});

test("while BSE is on its demo host no redemption, NFO or SIP can reach NSE, which is always live", async () => {
  const base = "https://starmfv2demo.bseindia.com";
  assert.deepEqual((await run(routing.DEFAULTS, { type: "r", base })).sent, ["BSE"]);
  const keep = n.openNfo;
  n.openNfo = async () => ({ scheme_isin: ISIN, scheme_name: "New Fund", min_investment: 500 });
  try {
    assert.deepEqual((await run(routing.DEFAULTS, { scheme: null })).sent, ["NSE"], "a live host");
    assert.equal((await run(routing.DEFAULTS, { scheme: null, base })).sent.includes("NSE"), false);
  } finally {
    n.openNfo = keep;
  }
  const xsp = { sxp_type: "sip", scheme: "B1", amount: 5000, freq: "m", start_date: "2099-01-05", txn_date: 5, ninstallments: 12 };
  const sip = await run(routing.DEFAULTS, { xsp });
  assert.deepEqual(sip.sent, ["BSE, NSE backup"], JSON.stringify(sip.body));
  assert.deepEqual((await run(routing.DEFAULTS, { xsp, base })).sent, ["BSE"]);
});

test("a redemption NSE takes is recorded as one even when its amount is not known", async () => {
  const keep = c.executeWithRetry;
  c.executeWithRetry = async (_s, _m, _b, res, _t, { fallback }) => res.json(await fallback());
  const handle = Object.getPrototypeOf(c).handleTrxnRequest;
  try {
    const r = await run(routing.DEFAULTS, { type: "r", all: true, through: handle });
    assert.deepEqual([r.sent, r.recorded.map((x) => [x.order_type, x.terminal, x.inv_amo])], [["NSE"], [["redeem", "NSE", 0]]]);
  } finally {
    delete c.executeWithRetry;
    assert.equal(c.executeWithRetry, keep);
  }
});
