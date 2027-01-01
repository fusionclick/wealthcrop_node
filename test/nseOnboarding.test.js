// Client 2027-01-01 — one onboarding opens the account on BSE and on NSE. BSE and NSE are both
// stubbed at axios: NSE has no test server, so nothing here may reach it.
const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const { configData } = require("../src/config");
const c = require("../src/controllers/StarMFController");
const n = require("../src/mf/nseOrders");

const PAN = "ABCPE1234F";
const BODY = {
  client_code: "ASH1234567", first_name: "Asha Kumari Rao", dob: "1990-04-11", email: "a@b.in", pan: PAN, dp_id: "87654321", client_id: "12345678",
  address: { line1: "12 Long Street", pincode: "411001" }, bank: { ifsc: "HDFC0000001", acc_no: "123456789012" },
};
const FATCA = { birth_place: "Nagpur", birth_country: "IN", wealth_source: "01", income_slab: "33", pep: "N", fatca_declared_at: "2026-12-31T20:10:05+00:00", fatca_declared_ip: "49.36.10.20" };
const INVESTOR = {
  name: "Asha Kumari Rao", email: "a@b.in", phone: "9876543210",
  profile: { dob: "1990-04-11", gender: "female", occupation: "employed", pan_number: PAN, address_line1: "12 Long Street", city: "Pune", state: "Maharashtra", pincode: "411001", ...FATCA },
  bank_accounts: [{ account_number: "123456789012", ifsc_code: "HDFC0000001" }],
};
const withUcc = { ...INVESTOR, kyc: { ucc_code: "ASH1234567", dp_id: "87654321", client_id: "12345678" } };
const bseSays = (status, data) => { throw Object.assign(new Error(`status ${status}`), { response: { status, data } }); };
const down = () => { throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); };
const nseOk = { register: "REG_SUCCESS", row: null };
const bseRecord = (ucc_status, pan = PAN) => ({ data: { ucc_status, holder: [{ identifier: [{ identifier_type: "pan", identifier_number: pan }] }] } });
const bseMissing = () => bseSays(400, { messages: [{ errcode: "record_not_found" }] });

/** Run one controller call against stubbed exchanges; returns the reply and every URL called. */
async function run(handler, req, { add = () => ({ status: "success", data: { client_code: "ASH1234567" } }), get = null, nse = nseOk, base = "https://bse.example.org", mode = "test", token = "t" } = {}) {
  const keep = { svc: c.uccService, post: axios.post, base: configData.baseUrl, token: c.accessToken, bse: c.bseToken, mode: process.env.NODE_ENV, down: c.loginDownUntil };
  const env = ["NSE_LOGIN_ID", "NSE_MEMBER_CODE", "NSE_MEMBER_KEY", "NSE_API_SECRET"];
  const old = env.map((k) => process.env[k]);
  env.forEach((k) => (process.env[k] = "x"));
  const calls = [];
  configData.baseUrl = base;
  process.env.NODE_ENV = mode;
  c.accessToken = c.bseToken = token;
  c.loginDownUntil = 0;
  c._uccCache = {};
  c.uccService = null; // the SDK has its own HTTP client: nothing here may use it
  // Without `get`, BSE knows the code once the investor has it or add_ucc took it.
  let known = Boolean(req.investor?.kyc?.ucc_code);
  axios.post = async (url, body) => {
    const name = url.split("/").pop();
    calls.push([name, body, url]);
    if (name === "login") return { data: { data: { access_token: "fresh" } } };
    if (name === "add_ucc") {
      const data = add();
      known = true;
      return { data };
    }
    if (name === "get_ucc") return { data: get ? get() : known ? bseRecord("ACTIVE") : bseMissing() };
    if (nse === "down" || nse.down?.includes(name)) throw new Error("timeout");
    const now = typeof nse.row === "function" ? nse.row(calls.filter(([x]) => x === name).length) : nse.row;
    const reply = {
      CLIENTCOMMON183: () => ({ reg_details: [{ ...body.reg_details[0], reg_id: "1", reg_status: nse.register, reg_remark: nse.register === "REG_SUCCESS" ? "" : "Invalid state" }] }),
      FATCA: () => ({ reg_details: [{ ...body.reg_details?.[0], reg_id: "2", reg_status: nse.fatca || "REG_SUCCESS", reg_remark: nse.fatca ? "Invalid TIN" : "" }] }),
      eLOG: () => ({ ...body, elog_status: nse.elog || "100", elog_status_message: nse.elog ? "PAN does not match" : "eLog Uploaded Successfully!!" }),
      KYC_CHECK: () => nse.kyc || { pan: body.pan_no, kyc_status: "S", kyc_status_remark: "KYC Validated" },
      EKYCREG: () => ({ link: "https://nseinvest.com/ekyc/1", message: "EKYC FRESH REGISTRATION REQUEST RECEVIED" }),
      GET_LINK: () => ({ firstHolderLink: "https://nseinvest.com/mf/abc" }),
      CLIENT_DETAIL_REPORT: () => ({ response_status: "S", report_data: now ? [now] : [] }),
    }[name]();
    return { status: 200, data: JSON.stringify(reply) };
  };
  const res = { code: 200 };
  res.status = (x) => ((res.code = x), res);
  res.json = (b) => ((res.body = b), res);
  try {
    await handler(req, res);
  } finally {
    Object.assign(axios, { post: keep.post });
    configData.baseUrl = keep.base;
    Object.assign(c, { accessToken: keep.token, bseToken: keep.bse, loginDownUntil: keep.down, uccService: keep.svc, _uccCache: {} });
    if (keep.mode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = keep.mode;
    env.forEach((k, i) => (old[i] === undefined ? delete process.env[k] : (process.env[k] = old[i])));
  }
  return { ...res, calls, sent: (name) => calls.filter(([x]) => x === name).map(([, b]) => b) };
}
const add = (opts, investor = INVESTOR) => run(c.addUcc, { investor, body: { ...BODY } }, opts);
const status = (opts) => run(c.kycBseStatus, { ucc: "ASH1234567", investor: withUcc, body: {} }, opts);
const row = (over = {}) => ({ client_code: "ASH1234567", ucc_status: "Inactive", ucc_remediation: "FATCA Upload is pending", primary_holder_pan: PAN, ...over });

test("a PAN without valid KYC opens nothing, and asks NSE for no e-KYC on its own", async () => {
  const kyc = { kyc_status: "F", kyc_status_remark: "NOT AVAILABLE" };
  const r = await add({ add: down, mode: "production", nse: { ...nseOk, kyc } });
  assert.equal(r.code, 422);
  assert.equal(r.sent("CLIENTCOMMON183").length, 0);
  assert.equal(r.sent("EKYCREG").length, 0);
  assert.match(r.body.message, /KYC is not valid yet \(not available\).*EKYC/);
});

test("Proceed to EKYC: needs a listed AMC and consent, uses only the account's own details, one link per request", async () => {
  const layer = require("../src/route/all-routes/NseRoutes").stack.find((l) => l.route?.path === "/ekyc").route.stack;
  assert.equal(layer[0].handle, require("../src/middleware/requireInvestor").requireInvestor);
  const ekyc = (body) => run(layer.at(-1).handle, { investor: INVESTOR, body }, { mode: "production" });
  for (const body of [{}, { amc: "AXF", consent: true }, { amc: "toString", consent: true }, { amc: "H" }, { amc: "H", consent: "yes" }]) {
    const r = await ekyc(body);
    assert.deepEqual([r.code, r.calls.length], [400, 0]);
  }
  const r = await ekyc({ amc: "H", consent: true, pan: "ZZZPZ9999Z", email: "other@b.in" });
  assert.deepEqual(r.body, { status: "success", link: "https://nseinvest.com/ekyc/1" });
  assert.match(r.calls[0][2], /\/api\/v1\/EKYC\/EKYCREG$/);
  assert.deepEqual(r.sent("EKYCREG"), [{ amcCode: "H", panNo: PAN, mobileNo: "9876543210", invEmail: "a@b.in" }]);
  assert.equal((await ekyc({ amc: "H", consent: true })).calls.length, 0);
});

test("a KYC service that is down is not called an invalid PAN, and still opens nothing", async () => {
  for (const nse of [{ ...nseOk, kyc: { kyc_status: "F", kyc_status_remark: "SERVICE NOT REACHABLE" } }, { ...nseOk, down: ["KYC_CHECK"] }]) {
    const r = await add({ add: down, mode: "production", nse });
    assert.match(r.body.message, /could not check/);
    assert.deepEqual([r.sent("CLIENTCOMMON183").length, r.sent("EKYCREG").length], [0, 0]);
  }
});

test("both accounts open under one client code, and the investor gets NSE's approval link", async () => {
  const r = await add();
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.nse, { status: "pending", message: "", approval_link: "https://nseinvest.com/mf/abc" });
  const reg = r.sent("CLIENTCOMMON183")[0].reg_details[0];
  assert.equal(reg.client_code, r.sent("add_ucc")[0].data.investor.client_code);
  assert.deepEqual([reg.primary_holder_first_name, reg.primary_holder_middle_name, reg.primary_holder_last_name], ["ASHA", "KUMARI", "RAO"]);
  assert.deepEqual([reg.occupation_code, reg.city, reg.address_3], ["02", "PUNE", "Maharashtra"]);
});

test("the made-up demat number never reaches NSE, in the account or in its orders", async () => {
  const reg = (await add({ add: down }, { ...INVESTOR, kyc: { dp_id: "87654321", client_id: "12345678" } })).sent("CLIENTCOMMON183")[0].reg_details[0];
  assert.deepEqual([reg.client_type, reg.cdsl_dpid, reg.cdslcltid], ["P", "", ""]);
  let sent;
  const post = async (_p, b) => ((sent = b.transaction_details[0]), { transaction_details: [{ trxn_order_id: "1", trxn_status: "TRXN SUCCESS" }] });
  await n.placeOrder({ type: "p", amount: 1000, phys_or_demat: "D" }, { isin: "INF1", ucc: "U", post, master: async () => [{ isin: "INF1", code: "X", buy: true }] });
  assert.equal(sent.demat_physical, "P");
});

test("the KYC page sends no mobile: the investor's own number is used", async () => {
  assert.equal((await add()).sent("add_ucc")[0].data.holder[0].contact[0].contact_number, "9876543210");
});

test("details BSE calls wrong are corrected first; NSE is not opened with them", async () => {
  const r = await add({ add: () => bseSays(400, { messages: [{ msgid: 560, field: "postalcode" }] }) });
  assert.equal(r.code, 400);
  assert.equal(r.body.errors[0].field, "address.pincode");
  assert.equal(r.sent("CLIENTCOMMON183").length, 0);
});

test("BSE down: NSE alone opens; both down: an error, never a success", async () => {
  const one = await add({ add: down });
  assert.equal(one.code, 200);
  assert.deepEqual([one.body.status, one.body.bse_account, one.body.kyc.kyc_status], ["success", "missing", "pending"]);
  const none = await add({ add: down, nse: "down" });
  assert.equal(none.code, 500);
  assert.equal(none.body.nse.status, "unknown");
});

test("NSE refusing does not undo the BSE account", async () => {
  const r = await add({ nse: { register: "REG_FAILED", row: null } });
  assert.equal(r.code, 200);
  assert.equal(r.body.status, "success");
  assert.deepEqual([r.body.nse.status, r.body.nse.message], ["failed", "Invalid state"]);
});

test("a retry opens only what is missing, on the stored code", async () => {
  const nseOnly = await add({}, withUcc);
  assert.deepEqual([nseOnly.sent("add_ucc").length, nseOnly.sent("CLIENTCOMMON183").length], [0, 1]);
  const bseOnly = await add({ get: () => bseSays(400, { messages: [{ errcode: "record_not_found" }] }), nse: { register: "REG_SUCCESS", row: row() } }, withUcc);
  assert.deepEqual([bseOnly.sent("add_ucc").length, bseOnly.sent("CLIENTCOMMON183").length], [1, 0]);
  // BSE silent: it may well have the account, and re-adding would reset it.
  assert.equal((await add({ get: down }, withUcc)).sent("add_ucc").length, 0);
});

test("while BSE is on its demo host nothing is sent to NSE, which is always live", async () => {
  const r = await add({ base: "https://starmfv2demo.bseindia.com" });
  assert.equal(r.code, 200);
  assert.deepEqual(r.calls.map(([x]) => x), ["get_ucc", "add_ucc", "get_ucc"]);
  assert.equal(r.body.nse, undefined);
});

test("status: active on NSE verifies the investor when BSE has no account; pending does not", async () => {
  const missing = () => bseSays(400, { messages: [{ errcode: "record_not_found" }] });
  const ok = await status({ get: missing, nse: { row: row({ ucc_status: "Active" }) } });
  assert.deepEqual([ok.body.data.kyc_status, ok.body.data.bse_account, ok.body.data.nse.status], ["verified", "missing", "active"]);
  const wait = await status({ get: missing, nse: { row: row() } });
  assert.deepEqual([wait.body.data.kyc_status, wait.body.data.nse.message], ["pending", "FATCA Upload is pending"]);
  const both = await status({ nse: { row: null } });
  assert.deepEqual([both.body.data.kyc_status, both.body.data.nse.status], ["verified", "missing"]);
  assert.equal((await status({ nse: "down" })).body.data.kyc_status, "verified");
});

test("status: someone else's NSE account, or one with no PAN, verifies nobody", async () => {
  assert.equal((await status({ get: down, nse: { row: row({ ucc_status: "Active", primary_holder_pan: "ZZZPZ9999Z" }) } })).code, 403);
  assert.equal((await status({ get: down, nse: { row: row({ ucc_status: "Active", primary_holder_pan: "" }) } })).code, 502);
});

test("an order goes to NSE when BSE says the UCC cannot trade there, and for no other refusal", () => {
  const no = (...messages) => ({ status: "error", messages });
  assert.equal(n.uccNotOnBse(no({ errcode: "id_not_exist", field: "308262.ucc" })), true);
  assert.equal(n.uccNotOnBse(no({ errcode: "id_not_exist", field: "308262.scheme" })), false);
  assert.equal(n.uccNotOnBse(no({ errcode: "id_not_exist", field: "1.ucc" }, { errcode: "min", field: "1.amount" })), false);
  assert.equal(n.uccNotOnBse(no()), false);
  assert.equal(n.uccNotOnBse({ status: "success", messages: [{ errcode: "id_not_exist", field: "1.ucc" }] }), false);
});

const nseCalls = (r) => r.calls.map(([x]) => x).filter((x) => x !== "add_ucc" && x !== "get_ucc");
const without = (...keys) => ({ ...INVESTOR, profile: { ...INVESTOR.profile, ...Object.fromEntries(keys.map((k) => [k, null])) } });
const stored = (investor) => ({ ...investor, kyc: withUcc.kyc });

test("register, FATCA, eLOG, then the approval link, from the stored answers", async () => {
  const r = await add();
  assert.deepEqual(nseCalls(r), ["CLIENT_DETAIL_REPORT", "KYC_CHECK", "CLIENTCOMMON183", "FATCA", "eLOG", "GET_LINK"]);
  const f = r.sent("FATCA")[0].reg_details[0];
  assert.deepEqual([f.po_bir_inc, f.co_bir_inc, f.srce_wealt, f.inc_slab, f.pep_flag], ["NAGPUR", "IN", "01", "33", "N"]);
  // The investor's own IP and moment, in IST: 20:10 UTC on 31 Dec is already 1 Jan.
  const e = r.sent("eLOG")[0];
  assert.deepEqual([e.client_code, e.primary_holder_pan, e.primary_holder_ip_address, e.primary_holder_log_date], ["ASH1234567", PAN, "49.36.10.20", "01-JAN-27 01:40:05"]);
});

test("nothing is sent to NSE until the investor has declared, and the message says what is needed", async () => {
  const r = await add({}, without(...Object.keys(FATCA)));
  assert.deepEqual(nseCalls(r), []);
  assert.equal(r.code, 200); // the BSE account stands
  assert.equal(r.body.nse.status, "failed");
  assert.match(r.body.nse.message, /place of birth, country of birth, source of wealth, yearly income, political exposure, tax residency declaration/);
  assert.doesNotMatch(r.body.nse.message, /BSE|NSE/);
  assert.match((await add({}, without("fatca_declared_at"))).body.nse.message, /KYC: tax residency declaration\./);
  for (const k of ["fatca_declared_ip", "occupation", "gender", "state"]) {
    const one = await add({}, without(k));
    assert.deepEqual([k, one.body.nse.status, nseCalls(one)], [k, "failed", []]);
  }
});

test("a state NSE does not list stops before anything is sent", async () => {
  const r = await add({}, { ...INVESTOR, profile: { ...INVESTOR.profile, state: "Ladakh" } });
  assert.deepEqual([r.body.nse.status, nseCalls(r)], ["failed", []]);
  assert.match(r.body.nse.message, /Ladakh/);
});

test("a pending account gets FATCA and eLOG again; an active one gets nothing, declared or not", async () => {
  const again = await add({ nse: { register: "REG_SUCCESS", row: row() } }, withUcc);
  assert.deepEqual(nseCalls(again), ["CLIENT_DETAIL_REPORT", "FATCA", "eLOG", "GET_LINK"]);
  assert.deepEqual([again.body.nse.status, again.body.nse.message], ["pending", ""]);
  const active = { nse: { register: "REG_SUCCESS", row: row({ ucc_status: "Active" }) } };
  for (const who of [withUcc, stored(without(...Object.keys(FATCA)))]) {
    const r = await add(active, who);
    assert.deepEqual([r.body.nse.status, nseCalls(r)], ["active", ["CLIENT_DETAIL_REPORT"]]);
  }
  const undeclared = await add({ nse: { register: "REG_SUCCESS", row: row() } }, stored(without("fatca_declared_at")));
  assert.deepEqual([undeclared.body.nse.status, nseCalls(undeclared)], ["failed", ["CLIENT_DETAIL_REPORT"]]);
});

test("registered but FATCA or eLOG refused: pending, and the message says which", async () => {
  const f = (await add({ nse: { ...nseOk, fatca: "REG_FAILED" } }));
  assert.equal(f.sent("eLOG").length, 1);
  assert.deepEqual([f.body.nse.status, f.body.nse.approval_link], ["pending", "https://nseinvest.com/mf/abc"]);
  assert.match(f.body.nse.message, /still outstanding: tax declaration \(FATCA\): Invalid TIN$/);
  const e = (await add({ nse: { ...nseOk, elog: "101" } })).body.nse;
  assert.equal(e.status, "pending");
  assert.match(e.message, /still outstanding: declaration log \(eLOG\): PAN does not match$/);
});

test("a registration whose reply was lost still gets its FATCA and eLOG", async () => {
  const sent = [];
  const post = async (path, body) => {
    sent.push(path.split("/").pop());
    if (path.endsWith("KYC_CHECK")) return { kyc_status: "S" };
    if (path.endsWith("CLIENTCOMMON183")) throw new Error("timeout");
    if (path.endsWith("REPORT")) return { report_data: sent.includes("CLIENTCOMMON183") ? [row()] : [] };
    if (path.endsWith("FATCA")) return { reg_details: [{ reg_status: "REG_SUCCESS" }] };
    if (path.endsWith("eLOG")) return { elog_status: 100 };
    return { firstHolderLink: "https://nseinvest.com/mf/abc" };
  };
  assert.equal((await n.openAccount(n.uccInput(INVESTOR, "ASH1234567"), { post })).status, "pending");
  assert.deepEqual(sent, ["CLIENT_DETAIL_REPORT", "KYC_CHECK", "CLIENTCOMMON183", "CLIENT_DETAIL_REPORT", "FATCA", "eLOG", "GET_LINK"]);
});

test("admin onboarding: the declared answers come from body.fatca; null means not declared", async () => {
  const body = { ...BODY, mobile: "9876543210", gender: "female", occupation: "homemaker", place_of_birth: "Nagpur", address: { ...BODY.address, city: "Pune", state: "Maharashtra" }, fatca: FATCA };
  const r = await run(c.addUcc, { body });
  assert.equal(r.sent("FATCA")[0].reg_details[0].po_bir_inc, "NAGPUR");
  assert.equal(r.sent("add_ucc")[0].data.fatca[0].place_of_birth, "Nagpur");
  const none = await run(c.addUcc, { body: { ...body, fatca: null, place_of_birth: undefined } });
  assert.deepEqual([none.body.nse.status, nseCalls(none)], ["failed", []]);
  assert.equal("place_of_birth" in JSON.parse(JSON.stringify(none.sent("add_ucc")[0].data.fatca[0])), false);
});

test("BSE gets the investor's stored birth place, never the browser's city", async () => {
  const place = async (investor) => (await run(c.addUcc, { investor, body: { ...BODY, place_of_birth: "Pune" } })).sent("add_ucc")[0].data.fatca[0].place_of_birth;
  assert.equal(await place(INVESTOR), "Nagpur");
  assert.equal(await place(without("birth_place")), undefined);
});

// ── Whose account is it ───────────────────────────────────────────────────────────────────
const STRANGER = "ZZZPZ9999Z";
const WRITES = ["CLIENTCOMMON183", "FATCA", "eLOG", "GET_LINK"];
const wrote = (r) => nseCalls(r).filter((x) => WRITES.includes(x));

test("a code NSE has under another PAN, or under none, is refused: nothing uploaded, no link, not verified", async () => {
  for (const ucc_status of ["Active", "Inactive"]) for (const primary_holder_pan of [STRANGER, ""]) for (const who of [INVESTOR, withUcc]) {
    const r = await add({ add: down, get: bseMissing, nse: { ...nseOk, row: row({ ucc_status, primary_holder_pan }) } }, who);
    assert.deepEqual([r.code >= 400, r.body.status, r.body.kyc, r.body.nse.status, r.body.nse.approval_link, wrote(r)], [true, undefined, undefined, "failed", "", []]);
    assert.doesNotMatch(r.body.nse.message, /BSE|NSE/);
  }
  // The same when it only shows after a lost registration reply.
  const late = await add({ add: down, nse: { ...nseOk, down: ["CLIENTCOMMON183"], row: (n) => (n > 1 ? row({ ucc_status: "Active", primary_holder_pan: STRANGER }) : null) } });
  assert.deepEqual([late.body.nse.status, wrote(late)], ["failed", ["CLIENTCOMMON183"]]);
});

test("NSE is asked before it is sent a registration; no answer registers nothing", async () => {
  const r = await add({ nse: { ...nseOk, down: ["CLIENT_DETAIL_REPORT"] } });
  assert.deepEqual([r.body.nse.status, wrote(r)], ["unknown", []]);
  const own = await add({ nse: { ...nseOk, row: row({ ucc_status: "Active" }) } });
  assert.deepEqual([own.body.nse.status, wrote(own)], ["active", []]);
});

test("a new code BSE already has: another PAN is refused, our own is not sent again, no answer adds nothing", async () => {
  for (const pan of [STRANGER, ""]) {
    const r = await add({ get: () => bseRecord("ACTIVE", pan) });
    assert.deepEqual([r.code, r.sent("add_ucc").length, nseCalls(r)], [403, 0, []], pan);
  }
  const own = await add({ get: () => bseRecord("ACTIVE") });
  assert.deepEqual([own.code, own.sent("add_ucc").length, own.body.kyc.kyc_status], [200, 0, "verified"]);
  const silent = await add({ get: down });
  assert.deepEqual([silent.sent("add_ucc").length, silent.body.bse_account, silent.body.kyc.kyc_status], [0, "unknown", "unknown"]);
  // The stored PAN decides, not the one the browser sends.
  const r = await run(c.addUcc, { investor: INVESTOR, body: { ...BODY, pan: STRANGER } }, { get: () => bseRecord("ACTIVE", STRANGER) });
  assert.equal(r.code, 403);
});

test("a rejected BSE record is sent again with the corrected details; active and pending are not", async () => {
  for (const [st, times] of [["REJECTED", 1], ["ACTIVE", 0], ["PENDING_VERIFICATION", 0]]) {
    assert.equal((await add({ get: () => bseRecord(st) }, withUcc)).sent("add_ucc").length, times, st);
  }
});

test("an expired BSE token is renewed once, and the question asked again", async () => {
  let asked = 0;
  const get = () => (++asked === 1 ? bseSays(401, "<html>401 Authorization Required</html>") : bseRecord("ACTIVE"));
  const r = await status({ get, nse: { row: null } });
  assert.deepEqual([r.body.data.kyc_status, r.sent("login").length, asked], ["verified", 1, 2]);
  asked = 0;
  const still = await status({ get: () => (asked++, bseSays(401, "x")), nse: { row: null } });
  assert.deepEqual([still.code, asked], [502, 2]);
});

test("status: an exchange that did not answer never turns a verified investor into pending", async () => {
  const kyc = async (opts) => (await status(opts)).body.data.kyc_status;
  assert.equal(await kyc({ get: down, nse: { row: row() } }), "unknown");
  assert.equal(await kyc({ get: () => bseRecord("PENDING"), nse: "down" }), "unknown");
  assert.equal(await kyc({ get: () => bseRecord("PENDING"), nse: { row: row() } }), "pending");
  const noPan = (await status({ get: bseMissing, nse: { row: row({ primary_holder_pan: "" }) } }));
  assert.equal(noPan.sent("GET_LINK").length, 0);
});

test("no step that could run past the time limit is started", async () => {
  const sent = [];
  const post = async (path) => {
    sent.push(path.split("/").pop());
    if (path.endsWith("REPORT")) return { report_data: [] };
    return { reg_details: [{ reg_status: "REG_SUCCESS" }], elog_status: 100, firstHolderLink: "https://nseinvest.com/x" };
  };
  const u = n.uccInput(INVESTOR, "ASH1234567");
  const late = await n.openAccount(u, { post, until: Date.now() + 20000 });
  assert.deepEqual([late.status, sent], ["failed", ["CLIENT_DETAIL_REPORT"]]);
  assert.match(late.message, /submit again/);
  sent.length = 0;
  const gone = async (path) => (path.endsWith("REPORT") ? (sent.push("look"), { report_data: [row()] }) : post(path));
  const short = await n.openAccount(u, { existing: true, post: gone, until: Date.now() + 5000 });
  assert.deepEqual([short.status, short.approval_link, sent], ["pending", "", ["look"]]);
});

// ── Owner 2027-01-01 — production opens NSE only ──────────────────────────────────────────
const { requireLiveBse } = require("../src/middleware/requireInvestor");
const toBse = (r) => r.calls.filter(([, , url]) => !/nsemfdesk/.test(url)).map(([x]) => x);
const DEMO = "https://starmfv2demo.bseindia.com";

test("production: registration, FATCA, eLOG and link once each, and no request to BSE", async () => {
  for (const base of [DEMO, "https://bse.example.org"]) for (const token of ["t", ""]) {
    const r = await add({ mode: "production", base, token });
    assert.deepEqual([r.code, r.body.status, r.body.bse_account, r.body.kyc.kyc_status, r.body.data.client_code], [200, "success", "not_live", "pending", "ASH1234567"]);
    assert.deepEqual(r.calls.map(([x]) => x), ["CLIENT_DETAIL_REPORT", "KYC_CHECK", ...WRITES]);
    assert.deepEqual(toBse(r), []);
  }
  const body = { ...BODY, mobile: "9876543210", gender: "female", occupation: "homemaker", address: { ...BODY.address, city: "Pune", state: "Maharashtra" }, fatca: FATCA };
  const admin = await run(c.addUcc, { body }, { mode: "production", base: DEMO });
  assert.deepEqual([admin.body.status, admin.body.bse_account, toBse(admin)], ["success", "not_live", []]);
});

test("production: NSE not opening is an error that carries no client code, and keeps the reason", async () => {
  const cases = [
    [{}, without("fatca_declared_at"), "failed", []],
    [{}, without("pan_number"), "failed", []],
    [{ nse: { ...nseOk, row: row({ ucc_status: "Active", primary_holder_pan: STRANGER }) } }, INVESTOR, "failed", []],
    [{ nse: { register: "REG_FAILED", row: null } }, INVESTOR, "failed", ["CLIENTCOMMON183"]],
    [{ nse: "down" }, INVESTOR, "unknown", []],
  ];
  for (const [opts, who, want, sent] of cases) {
    const r = await add({ mode: "production", base: DEMO, ...opts }, who);
    assert.deepEqual([r.code >= 400, r.body.status, r.body.data, r.body.nse.status, r.body.bse_account, wrote(r), toBse(r)], [true, "error", undefined, want, "not_live", sent, []]);
    assert.ok(r.body.message);
    assert.doesNotMatch(r.body.message, /BSE|NSE/);
  }
});

test("production: a second tab's new code is not a second account; the first code is kept until it is refused", async () => {
  const send = (client_code, nse) => run(c.addUcc, { investor: INVESTOR, body: { ...BODY, client_code } }, { mode: "production", base: DEMO, ...(nse ? { nse } : {}) });
  c._codeFor = {};
  await send("ASH1234567", "down");
  assert.equal((await send("ASH7654321")).body.data.client_code, "ASH1234567");
  await send("ASH7654321", { register: "REG_FAILED", row: null });
  assert.equal((await send("ASH7654321")).body.data.client_code, "ASH7654321");
  c._codeFor = {};
});

test("production: the status read asks NSE only", async () => {
  const at = (nse) => status({ mode: "production", base: DEMO, token: "", nse });
  const active = await at({ row: row({ ucc_status: "Active" }) });
  assert.deepEqual([active.body.data.kyc_status, active.body.data.bse_account, active.body.data.nse.status], ["verified", "not_live", "active"]);
  const pending = await at({ row: row() });
  assert.deepEqual([pending.body.data.kyc_status, pending.body.data.nse.approval_link], ["pending", "https://nseinvest.com/mf/abc"]);
  const none = await at({ row: null });
  assert.deepEqual([none.body.data.kyc_status, none.body.data.bse_account, none.body.data.nse.status], ["unknown", "not_live", "missing"]);
  const silent = await at("down");
  assert.equal(silent.code, 502);
  const other = await at({ row: row({ ucc_status: "Active", primary_holder_pan: STRANGER }) });
  assert.equal(other.code, 403);
  for (const r of [active, pending, none, silent, other]) assert.deepEqual(toBse(r), []);
});

test("production: opening accounts is the only exchange action let through, and orders stay off NSE", async () => {
  const routes = require("fs").readFileSync(require.resolve("../src/route/all-routes/AllRoutes"), "utf8");
  const gated = [...routes.match(/exchangeActions = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(gated.length > 20);
  const env = ["NODE_ENV", "NSE_LOGIN_ID", "NSE_MEMBER_CODE", "NSE_MEMBER_KEY", "NSE_API_SECRET"];
  const old = env.map((k) => process.env[k]);
  const base = configData.baseUrl;
  const code = (path) => {
    let out = 200;
    requireLiveBse({ path }, { status: (x) => ((out = x), { json() {} }) }, () => {});
    return out;
  };
  try {
    env.forEach((k) => (process.env[k] = "x"));
    process.env.NODE_ENV = "production";
    configData.baseUrl = DEMO;
    assert.deepEqual(gated.filter((p) => code(p) === 200), ["/v2/add_ucc", "/internal/add_ucc"]);
    assert.deepEqual([code("/mandate"), code("/pg/x")], [503, 503]);
    assert.equal(c.onNse(), false);
    delete process.env.NSE_API_SECRET;
    assert.deepEqual(gated.filter((p) => code(p) === 200), []);
  } finally {
    configData.baseUrl = base;
    env.forEach((k, i) => (old[i] === undefined ? delete process.env[k] : (process.env[k] = old[i])));
  }
});
