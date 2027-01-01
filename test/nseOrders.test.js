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
  const u = n.uccPayload({ client_code: "WC1", first_name: "Asha", last_name: "Rao", dob: "1990-04-11", gender: "F", pan: "abcpd1234f", mobile: "+91 98765 43210", email: "a@b.in", address: { line1: "12 Long Street", city: "Pune", state: "Maharashtra", pincode: "411001" }, bank: { acc_no: "123456789", ifsc: "hdfc0000001" } });
  assert.equal(n.UCC_KEYS.length, 175);
  assert.deepEqual(Object.keys(u), n.UCC_KEYS);
  assert.equal(u.primary_holder_dob_incorporation, "11/04/1990");
  assert.equal(u.primary_holder_pan, "ABCPD1234F");
  assert.equal(u.indian_mobile_no, "9876543210");
  assert.equal(u.gender, "F");
  assert.equal(u.client_type, "P");
  assert.equal(u.state, "MA");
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
  const { uccInput } = require("../src/mf/nseOrders");
  const u = uccInput({
    name: "Asha Kumari Rao", email: "a@b.in", phone: "9876543210",
    profile: { dob: "1990-04-11", gender: "F", pan_number: "ABCPD1234F", address_line1: "12 Long Street", city: "Pune", state: "Maharashtra", pincode: "411001" },
    bank_accounts: [{ account_number: "123456789", ifsc_code: "HDFC0000001" }],
    kyc: { dp_id: "", client_id: "" },
  }, "WC1");
  assert.deepEqual([u.first_name, u.middle_name, u.last_name], ["Asha", "Kumari", "Rao"]);
  const row = n.uccPayload(u);
  assert.equal(row.client_code, "WC1");
  assert.equal(row.account_no_1, "123456789");
  assert.equal(row.city, "PUNE");
});

const PERSON = { client_code: "WC1", first_name: "Asha", last_name: "Rao", dob: "1990-04-11", gender: "other", occupation: "employed", pan: "ABCPD1234F", mobile: "9876543210", email: "a@b.in", address: { line1: "12 Long Street", city: "Kochi", state: "Kerala", pincode: "682001" }, bank: { acc_no: "123456789", ifsc: "HDFC0000001" }, fatca: { birth_place: "Nagpur", birth_country: "IN", wealth_source: "01", income_slab: 33, pep: "R", fatca_declared_at: "2026-12-31T20:10:05Z", fatca_declared_ip: "2401:4900::1" } };

test("UCC coded fields are the code tables' values", () => {
  const u = n.uccPayload(PERSON);
  const want = { tax_status: "01", gender: "O", occupation_code: "02", holding_nature: "SI", primary_holder_pan_exempt: "N", client_type: "P", pms: "N", default_dp: "", account_type_1: "SB", default_bank_flag_1: "Y", div_pay_mode: "02", state: "KE", country: "INDIA", communication_mode: "E", primary_holder_kyc_type: "K", paperless_flag: "Z", mobile_declaration_flag: "SE", email_declaration_flag: "SE", nomination_opt: "N" };
  assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, u[k]])), want);
  const demat = n.uccPayload({ ...PERSON, dp_id: "12064200", client_id: "1206420012345123" });
  assert.deepEqual([demat.client_type, demat.default_dp], ["D", "CDSL"]);
});

test("state names map to NSE's own codes, and an unlisted one is refused", () => {
  const code = (state) => n.uccPayload({ ...PERSON, address: { ...PERSON.address, state } }).state;
  const want = { "Jammu & Kashmir": "JM", "Jammu and Kashmir": "JM", Jharkhand: "JK", Delhi: "ND", "NEW DELHI": "ND", Odisha: "OR", Orissa: "OR", Chhattisgarh: "CG", Chattisgarh: "CG", Uttarakhand: "UL", "Uttar Pradesh": "UP", Puducherry: "PO", "Andaman & Nicobar Islands": "AN", "tamil nadu ": "TN", Bihar: "BH" };
  for (const [name, c] of Object.entries(want)) assert.equal(code(name), c, name);
  for (const bad of ["Ladakh", "", undefined, "constructor"]) assert.throws(() => code(bad), /state/);
});

test("every occupation the form offers has its UCC code and its FATCA code and type", () => {
  const want = { student: "07 07 O", employed: "02 02 S", "self-employed": "01 01 B", freelancer: "01 01 B", unemployed: "08 08 O", "business owner": "01 01 B", "government employee": "02 44 S", "private sector employee": "02 41 S", homemaker: "06 06 O", retired: "05 05 O", intern: "08 08 O", other: "08 08 O" };
  for (const [occupation, codes] of Object.entries(want)) {
    const f = n.fatcaPayload({ ...PERSON, occupation });
    assert.equal([n.uccPayload({ ...PERSON, occupation }).occupation_code, f.occ_code, f.occ_type].join(" "), codes, occupation);
  }
});

test("FATCA row: all 75 documented keys, resident in India only, and no blank mandatory field", () => {
  const f = n.fatcaPayload(PERSON);
  assert.equal(n.FATCA_KEYS.length, 75);
  assert.deepEqual(Object.keys(f), n.FATCA_KEYS);
  assert.deepEqual(Object.fromEntries(Object.entries(f).filter(([, v]) => v !== "")), {
    pan_rp: "ABCPD1234F", inv_name: "ASHA RAO", dob: "11/04/1990", tax_status: "01", data_src: "E", addr_type: "1", po_bir_inc: "NAGPUR", co_bir_inc: "IN",
    tax_res1: "IN", tpin1: "ABCPD1234F", id1_type: "C", srce_wealt: "01", inc_slab: "33", pep_flag: "R", occ_code: "02", occ_type: "S",
    exch_name: "O", ubo_appl: "N", sdf_flag: "Y", ubo_df: "N", log_name: "ASHA RAO",
  });
});

test("eLOG: IST time in NSE's format; no IP, or a time without its offset, is refused", () => {
  const at = (fatca) => n.elogPayload({ ...PERSON, fatca: { ...PERSON.fatca, ...fatca } });
  assert.deepEqual([at({}).primary_holder_log_date, at({}).primary_holder_ip_address], ["01-JAN-27 01:40:05", "2401:4900::1"]);
  assert.equal(at({ fatca_declared_at: "2026-07-17T16:10:39.000000+05:30" }).primary_holder_log_date, "17-JUL-26 16:10:39");
  for (const bad of [{ fatca_declared_ip: null }, { fatca_declared_at: "2026-07-17 16:10:39" }, { fatca_declared_at: null }]) assert.throws(() => at(bad), /declaration/);
});

test("UCC: a missing or malformed answer is refused by name before anything is sent", () => {
  const a = PERSON.address;
  const b = PERSON.bank;
  const bad = {
    "client code": [{ client_code: "" }, { client_code: "ABCDEFGHIJK" }],
    gender: [{ gender: "" }],
    PAN: [{ pan: "" }, { pan: "ABCCD1234F" }, { pan: "ABCPD1234" }],
    "bank account number": [{ bank: { ...b, acc_no: "" } }, { bank: { ...b, acc_no: "12AB" } }, { bank: undefined }],
    "bank IFSC": [{ bank: { ...b, ifsc: null } }, { bank: { ...b, ifsc: "HDFC1000001" } }],
    "date of birth": [{ dob: "" }, { dob: "1990-02-31" }, { dob: "11/04/1990" }, { dob: "2990-01-01" }],
    "mobile number": [{ mobile: "" }, { mobile: "12345" }],
    email: [{ email: "" }, { email: "a@b" }, { email: `${"a".repeat(50)}@b.in` }],
    address: [{ address: { ...a, line1: " " } }],
    city: [{ address: { ...a, city: "" } }],
    pincode: [{ address: { ...a, pincode: "0123" } }],
  };
  for (const [name, cases] of Object.entries(bad)) for (const over of cases) {
    assert.throws(() => n.uccPayload({ ...PERSON, ...over }), new RegExp(`KYC: .*${name}`), `${name} ${JSON.stringify(over)}`);
  }
});

test("a DigiLocker address over 120 characters continues on line 2, with nothing lost", () => {
  const a = PERSON.address;
  const line1 = `S/O: Ram Rao,FLAT NO 5,${"LONG COLONY,".repeat(8)}North District,Kerala,682001`;
  assert.ok(line1.length > 120);
  const row = n.uccPayload({ ...PERSON, address: { ...a, line1, line2: "Kochi" } });
  assert.ok(row.address_1.length <= 120 && row.address_2.length <= 120);
  assert.equal(`${row.address_1},${row.address_2}`, `${line1}, Kochi`);
  const short = n.uccPayload({ ...PERSON, address: { ...a, line2: "Kochi" } });
  assert.deepEqual([short.address_1, short.address_2], ["12 Long Street", "Kochi"]);
  assert.throws(() => n.uccPayload({ ...PERSON, address: { ...a, line1: "A ".repeat(200) } }), /KYC: .*address/);
});

const NOMINEE = { name: "Ravi Rao", relation: "Spouse", dob: "1988-02-03", percentage: 100, mobile: "9876500000", email: "r@b.in", id_type: "2", id_number: "1234", same_address: true };
test("nominees on file are sent to the exchange; none on file stays nomination N", () => {
  const none = n.uccPayload(PERSON);
  assert.deepEqual([none.nomination_opt, none.nomination_authentication, none.nominee_1_name, none.nominee_soa], ["N", "", "", ""]);
  const row = n.uccPayload({ ...PERSON, nominees: [NOMINEE] });
  assert.deepEqual(Object.keys(row).sort(), [...n.UCC_KEYS].sort());
  const want = { nomination_opt: "Y", nomination_authentication: "O", nominee_soa: "N", nominee_1_name: "RAVI RAO", nominee_1_relationship: "20", nominee_1_applicable: "100", nominee_1_minor_flag: "N", nominee_1_dob: "03/02/1988", nominee_1_guardian: "", nominee_1_identity_type: "2", nominee_1_identity_number: "1234", nominee_1_mobile: "9876500000", nominee_1_email: "r@b.in", nominee_1_address1: "Same address of First Holder", nominee_1_address2: "", nominee_1_city: "KOCHI", nominee_1_pin: "682001", nominee_1_country: "INDIA", nominee_2_name: "" };
  for (const [k, v] of Object.entries(want)) assert.equal(row[k], v, k);

  const address = "9 Hill Road, ".repeat(8).trim();
  const two = n.uccPayload({ ...PERSON, nominees: [
    { ...NOMINEE, percentage: 60, same_address: false, address, city: "Pune", pincode: "411001" },
    { ...NOMINEE, name: "Mira Rao", relation: "daughter", percentage: 40, dob: `${new Date().getFullYear() - 5}-01-01`, guardian_name: "Ravi Rao", guardian_pan: "ABCPD1234F" },
  ] });
  assert.ok([1, 2, 3].every((i) => two[`nominee_1_address${i}`].length <= 40));
  assert.equal([1, 2, 3].map((i) => two[`nominee_1_address${i}`]).join("").replace(/ /g, ""), address.replace(/ /g, ""));
  assert.deepEqual([two.nominee_1_city, two.nominee_1_applicable, two.nominee_2_relationship, two.nominee_2_minor_flag, two.nominee_2_guardian, two.nominee_2_guardian_pan], ["PUNE", "60", "04", "Y", "RAVI RAO", "ABCPD1234F"]);
});

test("v1.9.8: a nominee's id, contact and address are optional and go blank; an id type needs its number", () => {
  const only = { name: "Ravi Rao", relation: "Spouse", dob: "1988-02-03", percentage: 100 };
  const row = n.uccPayload({ ...PERSON, nominees: [only] });
  assert.deepEqual([row.nomination_opt, row.nominee_1_name, row.nominee_1_minor_flag], ["Y", "RAVI RAO", "N"]);
  for (const k of ["identity_type", "identity_number", "email", "mobile", "address1", "city", "pin", "country"]) assert.equal(row[`nominee_1_${k}`], "", k);
  assert.throws(() => n.uccPayload({ ...PERSON, nominees: [{ ...only, id_type: "1" }] }), /nominee's ID/);
  assert.equal(n.uccPayload({ ...PERSON, occupation: "professional" }).occupation_code, "03");
  assert.equal(n.uccPayload({ ...PERSON, occupation: "agriculture" }).occupation_code, "04");
});

test("an incomplete nominee stops the account, by name; it is never dropped", () => {
  const bad = {
    name: { name: "R4vi" }, relationship: { relation: "Friend" }, "date of birth": { dob: null }, "mobile number": { mobile: "12345" }, email: { email: "x" },
    ID: { id_number: "123456789012" }, address: { same_address: false, pincode: "0123" }, shares: { percentage: 50 }, guardian: { dob: `${new Date().getFullYear() - 5}-01-01` },
  };
  for (const [label, over] of Object.entries(bad)) assert.throws(() => n.uccPayload({ ...PERSON, nominees: [{ ...NOMINEE, ...over }] }), new RegExp(`nominee.*${label}`), label);
  assert.deepEqual(n.uccInput({ name: "A B", nominees: [NOMINEE] }, "X").nominees, [NOMINEE]);
});

test("placeOrder: a lost reply is looked up once by our own reference; nothing found stays unconfirmed", async () => {
  const place = async (answer, rows = []) => {
    const sent = [];
    const post = async (path, body) => {
      sent.push(path);
      if (path === "transaction/NORMAL") return answer();
      assert.equal(body.member_unique_ids, "M1");
      return { report_data: rows };
    };
    const out = await n.placeOrder({ type: "p", amount: 1000, mem_ord_ref_id: "M1" }, { isin: "INF579M01AV5", ucc: "WC1", post, master }).catch((e) => e);
    return { out, sent, text: out instanceof Error ? n.orderProblem(out) : "" };
  };
  const lost = [() => { throw new Error("NSE unreachable: timeout"); }, () => "<html>busy</html>", () => ({ transaction_details: [] }), () => ({ transaction_details: [{ trxn_status: "" }] })];
  const row = { member_unique_id: "M1", client_code: "WC1", order_id: 55, order_status: "VALID" };
  for (const answer of lost) {
    const none = await place(answer);
    assert.match(none.text, /may still have been placed, so please do not place it again/);
    assert.doesNotMatch(none.text, /did not accept|BSE|NSE/);
    assert.equal(none.sent.length, 2);
    assert.equal((await place(answer, [row])).out.data.items[0].id, "55");
  }
  for (const other of [{ ...row, client_code: "WC2" }, { ...row, member_unique_id: "M2" }, { ...row, order_status: "INVALID" }]) {
    assert.ok((await place(lost[0], [other])).out instanceof Error);
  }
  const no = await place(() => ({ transaction_details: [{ trxn_status: "TRXN FAILED", trxn_remark: "NSE says no" }] }));
  assert.deepEqual([no.sent.length, no.text], [1, "The exchange did not accept the order: The exchange says no"]);
  const early = await n.placeOrder({ type: "p" }, { isin: "INF999X01ZZ9", ucc: "WC1", master }).catch(n.orderProblem);
  assert.equal(early, "No order was placed: This scheme is not available on the exchange.");
});

test("every bank on file goes to NSE, the default first, with its type and MICR", () => {
  const bank = (account_number, more) => ({ account_number, ifsc_code: "hdfc0000001", ...more });
  const input = (bank_accounts) => ({ ...PERSON, bank: undefined, ...(({ banks, cheque_name, div_pay_mode }) => ({ banks, cheque_name, div_pay_mode }))(n.uccInput({ name: "A B", bank_accounts }, "X")) });
  const row = n.uccPayload(input([bank("987654321", { account_type: "CB", cheque_name: "A RAO", div_pay_mode: "04" }), bank("123456789", { micr_no: "700240002", cheque_name: "NOT THIS" })]));
  assert.deepEqual([1, 2, 3].map((i) => ["account_type", "account_no", "micr_no", "ifsc_code", "default_bank_flag"].map((k) => row[`${k}_${i}`])), [
    ["CB", "987654321", "", "HDFC0000001", "Y"], ["SB", "123456789", "700240002", "HDFC0000001", "N"], ["", "", "", "", ""]]);
  assert.deepEqual([row.cheque_name, row.div_pay_mode], ["A RAO", "04"]);
  // Saved before these questions existed: savings, direct credit, as until now.
  const old = n.uccPayload(input([bank("123456789")]));
  assert.deepEqual([old.account_type_1, old.micr_no_1, old.cheque_name, old.div_pay_mode, Object.keys(old).length], ["SB", "", "", "02", Object.keys(row).length]);
  assert.throws(() => n.uccPayload(input([bank("123456789"), bank("12")])), /bank account number/);
  assert.throws(() => n.uccPayload(input([])), /bank account number, bank IFSC/);
});
