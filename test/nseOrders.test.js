// QA B3 — NSE fallback payloads, checked against NSEMF_API_Details v1.9.5's own samples.
const test = require("node:test");
const assert = require("node:assert");
const n = require("../src/mf/nseOrders");

const MASTER = [
  "UNIQUE SR NO|SCHEME CODE|RTA SCHEME CODE|AMC SCHEME CODE|ISIN|AMC CODE|SCHEME TYPE|PLAN TYPE|SCHEME NAME|PURCHASE ALLOWED|PURCHASE TRANSACTION MODE|NEW PURCHASE MIN AMOUNT|ADDITIONAL PURCHASE MIN AMOUNT|ADDITIONAL PURCHASE MAX AMOUNT|PURCHASE AMOUNT MULTIPLIER|PURCHASE CUTOFF TIME|REDEMPTION ALLOWED",
  "38352|IIIBHRG-GR|IBHRG|IBHRG|INF579M01AV5|360_ONE_MUTUALFUND_MF|DEBT|NORMAL|360 ONE BALANCED HYBRID FUND - REGULAR PLAN - GROWTH|Y|DP|1000|1000|0|1|14:30:00|Y",
  "1|LIQ-GR-L1|X|X|INF000L01AA1|AMC_A|DEBT|NORMAL|LIQUID L1|Y|DP|1|1|0|1|13:30:00|Y",
  "2|LIQ-GR|X|X|INF000L01AA1|AMC_A|DEBT|NORMAL|LIQUID|Y|DP|1|1|0|1|13:30:00|Y",
  "3|SHUT-GR|X|X|INF000S01AA1|AMC_B|EQUITY|NORMAL|CLOSED|N|DP|1|1|0|1|15:00:00|Y",
].join("\n");
const master = async () => n.parseMaster(MASTER);

test("a BSE scheme is found on NSE by ISIN; plain code over -L1; closed for purchase = none", async () => {
  const rows = await master();
  assert.equal(n.pickScheme(rows, "inf579m01av5").code, "IIIBHRG-GR");
  assert.equal(n.pickScheme(rows, "INF579M01AV5").amc, "360_ONE_MUTUALFUND_MF");
  assert.equal(n.pickScheme(rows, "INF000L01AA1").code, "LIQ-GR");
  assert.equal(n.pickScheme(rows, "INF000S01AA1", "p"), null);
  assert.equal(n.pickScheme(rows, "INF000S01AA1", "r").code, "SHUT-GR");
});

test("NFOs: settlement MF rows, open..close from start/maturity date, regular growth only", () => {
  // Columns and rows as on the live master, 2026-12-08 (trimmed to the ones parseMaster reads).
  const H = "SCHEME CODE|ISIN|AMC CODE|SCHEME TYPE|SCHEME NAME|PURCHASE ALLOWED|NEW PURCHASE MIN AMOUNT|SETTLEMENT TYPE|SCHEME START DATE|MATURITY DATE";
  const rows = n.parseMaster([
    H,
    "172DARG-GR|INF2JJD01227|ABAKKUS_MF|EQUITY|ABAKKUS DYNAMIC ASSET ALLOCATION FUND - REGULAR GROWTH|Y|500|MF|08-12-2026|22-12-2026",
    "B1494A-DP|INF209KC1AA9|BIRLASUNLIFEMUTUALFUND_MF|DEBT|ADITYA BIRLA SUN LIFE FMP-SERIES VD -REGULAR IDCW PAYOUT|Y|1000|MF|01-12-2026|08-12-2026",
    "X-DIR|INF000D01AA1|AMC_MF|EQUITY|SOME FUND - DIRECT GROWTH|Y|500|MF|08-12-2026|22-12-2026",
    "AXFNNGP-GR|INF846KA1622|AXISMUTUALFUND_MF|EQUITY|AXIS NIFTY EV INDEX FUND REGULAR GROWTH|Y|100|T2|16-10-2026|30-10-2099",
    "Y-OPEN|INF000Y01AA1|AMC_MF|EQUITY|OPEN ENDED BUT MF - REGULAR GROWTH|Y|100|MF|16-10-2026|30-10-2099",
  ].join("\n"));
  assert.deepEqual(n.nseNfos(rows), [
    {
      id: "nse:172DARG-GR", source: "nse", scheme_name: "ABAKKUS DYNAMIC ASSET ALLOCATION FUND - REGULAR GROWTH", amc: "ABAKKUS",
      category: "Equity", sub_category: null, risk: null, open_date: "2026-12-08", close_date: "2026-12-22",
      min_investment: 500, min_sip: null, scheme_bse_code: null, scheme_isin: "INF2JJD01227", sid_url: null,
    },
  ]);
});

test("openNfo: an NSE NFO by ISIN, only while open today (IST)", async () => {
  const H = "SCHEME CODE|ISIN|AMC CODE|SCHEME TYPE|SCHEME NAME|PURCHASE ALLOWED|NEW PURCHASE MIN AMOUNT|SETTLEMENT TYPE|SCHEME START DATE|MATURITY DATE";
  const m = async () => n.parseMaster([H, "172DARG-GR|INF2JJD01227|ABAKKUS_MF|EQUITY|ABAKKUS DYNAMIC ASSET ALLOCATION FUND - REGULAR GROWTH|Y|500|MF|08-12-2026|22-12-2026"].join("\n"));
  const at = (iso) => Date.parse(iso);
  assert.equal((await n.openNfo("inf2jjd01227", { master: m, now: at("2026-12-22T18:00:00Z") })).min_investment, 500); // 23:30 IST, last day
  assert.equal(await n.openNfo("INF2JJD01227", { master: m, now: at("2026-12-22T19:00:00Z") }), null); // 00:30 IST next day
  assert.equal(await n.openNfo("INF2JJD01227", { master: m, now: at("2026-12-07T12:00:00Z") }), null); // not open yet
  assert.equal(await n.openNfo("172DARG-GR", { master: m, now: at("2026-12-10T12:00:00Z") }), null); // a code, not an ISIN
});

test("purchase payload matches the spec sample's keys; execution-only declares N with no EUIN", () => {
  const p = n.orderPayload(
    { type: "p", amount: 5000, phys_or_demat: "P", mem_ord_ref_id: "ref-1", mobnum: "9876543210", email: "a@b.in" },
    { schemeCode: "IIIBHRG-GR", ucc: "WC1" }
  );
  const SAMPLE_KEYS = "order_ref_number scheme_code trxn_type buy_sell_type client_code demat_physical order_amount folio_no remarks kyc_flag sub_broker_code euin_number euin_declaration min_redemption_flag dpc_flag all_units redemption_units sub_broker_arn bank_ref_no account_no mobile_no email mandate_id filler1 member_unique_id".split(" ");
  assert.deepEqual(Object.keys(p).sort(), SAMPLE_KEYS.sort());
  assert.equal(p.trxn_type, "P");
  assert.equal(p.buy_sell_type, "FRESH");
  assert.equal(p.demat_physical, "P");
  assert.equal(p.order_amount, "5000");
  assert.equal(p.euin_number, "");
  assert.equal(p.euin_declaration, "N");
  const r = n.orderPayload({ type: "r", all_units: true, folio: "123/45", phys_or_demat: "D", depository_acct: { depository: "N" } }, { schemeCode: "X", ucc: "WC1", euin: "E123456" });
  assert.equal(r.trxn_type, "R");
  assert.equal(r.buy_sell_type, "");
  assert.equal(r.all_units, "Y");
  assert.equal(r.order_amount, "");
  assert.equal(r.demat_physical, "N");
  assert.equal(r.euin_declaration, "Y");
});

test("placeOrder answers in the shape the screens read from BSE, tagged NSE; TRXN FAILED throws", async () => {
  const sent = [];
  const ok = async (path, body) => {
    sent.push([path, body]);
    return { transaction_details: [{ ...body.transaction_details[0], trxn_order_id: "432160000001", trxn_status: "TRXN SUCCESS", trxn_remark: "" }] };
  };
  const res = await n.placeOrder({ type: "p", amount: 1000, mem_ord_ref_id: "m1" }, { isin: "INF579M01AV5", ucc: "WC1", post: ok, master });
  assert.equal(res.exchange, "NSE");
  assert.equal(res.data.items[0].id, "432160000001");
  assert.equal(res.data.items[0].mem_ord_ref_id, "m1");
  assert.equal(sent[0][0], "transaction/NORMAL");
  assert.equal(sent[0][1].transaction_details[0].scheme_code, "IIIBHRG-GR");

  const bad = async (_p, body) => ({ transaction_details: [{ ...body.transaction_details[0], trxn_order_id: "", trxn_status: "TRXN FAILED", trxn_remark: "Client not authorized" }] });
  await assert.rejects(n.placeOrder({ type: "p", amount: 1000 }, { isin: "INF579M01AV5", ucc: "WC1", post: bad, master }), /Client not authorized/);
  await assert.rejects(n.placeOrder({ type: "p", amount: 1000 }, { isin: "INF999X01ZZ9", ucc: "WC1", post: ok, master }), /not available on NSE/);
  await assert.rejects(n.placeOrder({ type: "sw", amount: 1000 }, { isin: "INF579M01AV5", ucc: "WC1", post: ok, master }), /Only purchases and redemptions/);
});

test("payment link comes back in getPaymentLink's shape; no bank and no VPA is refused before NSE", async () => {
  let body;
  const post = async (_p, b) => ((body = b), { status: "success", short_url: "https://nse.short/abc", basket_id: "4321", remark: "successfully done." });
  const res = await n.paymentLink({ ucc: "WC1", orderIds: ["1", "2"], bank: { account_number: "123", ifsc_code: "hdfc0000001" }, post });
  assert.equal(res.response.data.exch_pg_page_link, "https://nse.short/abc");
  assert.equal(body.payment_mode, "NETBANKING");
  assert.equal(body.order_ids, "1,2");
  assert.equal(body.ifsc, "HDFC0000001");
  await assert.rejects(n.paymentLink({ ucc: "WC1", orderIds: ["1"], bank: {}, post }), /bank account/);
});

test("XSIP payload: spec frequency words, DD/MM/YYYY, mandate required; REG_FAILED throws", async () => {
  const x = n.xsipPayload({ frequency: "SEMI-ANNUALLY", start_date: "2026-12-10", amount: 500, installments: 12 }, { scheme: { code: "IIIBHRG-GR", amc: "AMC" }, ucc: "WC1", mandateId: "2024030710018", memberCode: "123" });
  assert.equal(x.frequency_type, "SEMI-ANNUAL");
  assert.equal(x.start_date, "10/12/2026");
  assert.equal(x.installment_no, "12");
  assert.equal(x.xsip_mandate_id, "2024030710018");
  assert.equal(x.frequency_allowed, "1");
  await assert.rejects(n.registerXsip({ amount: 500 }, { isin: "INF579M01AV5", ucc: "WC1", mandateId: "", master }), /mandate is needed/);
  const failing = async (_p, b) => ({ reg_data: [{ ...b.reg_data[0], reg_status: "REG_FAILED", reg_remark: "Mandate not approved" }] });
  await assert.rejects(n.registerXsip({ amount: 500, start_date: "2026-12-10" }, { isin: "INF579M01AV5", ucc: "WC1", mandateId: "1", post: failing, master }), /Mandate not approved/);
});

test("UCC payload carries all 175 spec columns, filled from addUcc's input", () => {
  const u = n.uccPayload({ client_code: "WC1", first_name: "Asha", last_name: "Rao", dob: "1990-04-11", gender: "F", pan: "abcpd1234f", mobile: "+91 98765 43210", email: "a@b.in", address: { line1: "12 Long Street", city: "Pune", state: "Maharashtra", pincode: "411001" }, bank: { acc_no: "1234", ifsc: "hdfc0000001" } });
  assert.equal(n.UCC_KEYS.length, 175);
  assert.deepEqual(Object.keys(u), n.UCC_KEYS);
  assert.equal(u.primary_holder_dob_incorporation, "11/04/1990");
  assert.equal(u.primary_holder_pan, "ABCPD1234F");
  assert.equal(u.indian_mobile_no, "9876543210");
  assert.equal(u.gender, "FEMALE");
  assert.equal(u.client_type, "NON DEMAT");
  assert.equal(u.state, "MAHARASHTRA");
  assert.equal(u.ifsc_code_1, "HDFC0000001");
});

test("only a request that certainly never reached BSE may go to NSE — a lost reply may be a placed order", () => {
  assert.equal(n.bseUnavailable("<html><title>502 Bad Gateway</title></html>"), true);
  assert.equal(n.bseUnavailable("<html>503 Service Temporarily Unavailable</html>"), true);
  assert.equal(n.bseUnavailable("<html>504 Gateway Time-out</html>"), false);
  assert.equal(n.bseUnavailable(undefined), false);
  assert.equal(n.bseUnavailable({ status: "error", messages: [] }), false);
  assert.equal(n.bseUnavailable({ status: "success" }), false);
  assert.equal(n.bseNeverConnected(Object.assign(new Error("x"), { code: "ECONNREFUSED" })), true);
  assert.equal(n.bseNeverConnected(Object.assign(new Error("x"), { code: "ECONNABORTED" })), false);
  assert.equal(n.bseNeverConnected(Object.assign(new Error("x"), { code: "ETIMEDOUT" })), false);
});

test("an investor already on file maps to the same UCC input addUcc takes", () => {
  const { uccInput } = require("../src/route/all-routes/NseRoutes");
  const u = uccInput({
    name: "Asha Kumari Rao", email: "a@b.in", phone: "9876543210",
    profile: { dob: "1990-04-11", gender: "F", pan_number: "ABCPD1234F", address_line1: "12 Long Street", city: "Pune", state: "Maharashtra", pincode: "411001" },
    bank_accounts: [{ account_number: "1234", ifsc_code: "HDFC0000001" }],
    kyc: { dp_id: "", client_id: "" },
  }, "WC1");
  assert.deepEqual([u.first_name, u.middle_name, u.last_name], ["Asha", "Kumari", "Rao"]);
  const row = n.uccPayload(u);
  assert.equal(row.client_code, "WC1");
  assert.equal(row.account_no_1, "1234");
  assert.equal(row.city, "PUNE");
});
