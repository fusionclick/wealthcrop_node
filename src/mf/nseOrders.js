// QA B3 — NSE NMF II as the fallback exchange: payloads and reply parsing, kept apart from
// the HTTP client (nse.js) so every shape here is unit-testable without NSE.
//
// Field names and samples are from NSEMF_API_Details v1.9.5. NSE has NO test server (UAT
// rejects our credentials) and every write is real, so nothing below that WRITES has been
// run against NSE yet — only MASTER_DOWNLOAD and the client report (read-only) have.
// Unverified, and the first live write will settle them:
//   - UCC: the spec's code tables (tax status, occupation, state, relation, declaration
//     flags) are separate NSE sheets we do not have. We send the words NSE's own 183-column
//     sample sends ("INDIVIDUAL", "SINGLE", "ELECTRONIC", "KRA COMPLIANT", "Self").
//   - euin_declaration: the spec says the EUIN is required when the declaration is Y, so
//     execution-only (no EUIN) is sent as N — the opposite of BSE's euin_flag.
const { nsePost, NseError } = require("./nse");

const KEEP_MS = 6 * 3600 * 1000;
const dmy = (d = new Date()) => {
  const t = d instanceof Date ? d : new Date(d);
  const ist = new Date(t.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
  return ist.split("-").reverse().join("/");
};
/** "YYYY-MM-DD" -> "DD/MM/YYYY"; anything else passes through. */
const isoToDmy = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || "")) ? String(v).slice(0, 10).split("-").reverse().join("/") : String(v || ""));
const s = (v) => (v == null ? "" : String(v).trim());
const yn = (v) => (v ? "Y" : "N");

// ── Scheme master ─────────────────────────────────────────────────────────────────────────
// NSE's scheme codes differ from BSE's, so a BSE scheme is found on NSE by ISIN.
let cache = { at: 0, rows: null, inflight: null };

function parseMaster(text) {
  const lines = String(text || "").split(/\r?\n/).filter(Boolean);
  const head = (lines.shift() || "").split("|").map((h) => h.trim().toUpperCase());
  const col = (name) => head.indexOf(name);
  const at = {
    code: col("SCHEME CODE"), isin: col("ISIN"), amc: col("AMC CODE"), name: col("SCHEME NAME"), buy: col("PURCHASE ALLOWED"), sell: col("REDEMPTION ALLOWED"),
    type: col("SCHEME TYPE"), min: col("NEW PURCHASE MIN AMOUNT"), settle: col("SETTLEMENT TYPE"), start: col("SCHEME START DATE"), end: col("MATURITY DATE"),
  };
  if (at.code < 0 || at.isin < 0) throw new NseError("NSE scheme master has no SCHEME CODE / ISIN column");
  return lines.map((l) => {
    const c = l.split("|");
    return {
      code: s(c[at.code]), isin: s(c[at.isin]).toUpperCase(), amc: s(c[at.amc]), name: s(c[at.name]), buy: s(c[at.buy]) === "Y", sell: s(c[at.sell]) === "Y",
      type: s(c[at.type]), min: Number(c[at.min]) || null, settle: s(c[at.settle]), start: s(c[at.start]), end: s(c[at.end]),
    };
  });
}

// ── NFOs ──────────────────────────────────────────────────────────────────────────────────
// Read off the live master 2026-12-08: an NFO is a row with SETTLEMENT TYPE "MF" (184 of
// 13,939), whose SCHEME START DATE / MATURITY DATE are the offer's open / close dates
// (DD-MM-YYYY), e.g. Abakkus Dynamic Asset Allocation 08-12-2026 .. 22-12-2026. Same shape as
// BSE's NFO rows (scheme.js nfoFromRow); regular growth only, like BSE's.
const isoDay = (v) => {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(s(v));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const titleWord = (v) => s(v).charAt(0) + s(v).slice(1).toLowerCase();

function nseNfos(rows) {
  const out = [];
  for (const r of rows || []) {
    if (r.settle !== "MF" || /\bDIRECT\b|IDCW|DIVIDEND/i.test(r.name)) continue;
    const open = isoDay(r.start);
    const close = isoDay(r.end);
    // An open-ended scheme's MATURITY DATE is 2099: that is not an offer window.
    if (!open || !close || close < open || Date.parse(close) - Date.parse(open) > 90 * 86400000) continue;
    out.push({
      id: `nse:${r.code}`,
      source: "nse",
      scheme_name: r.name,
      amc: r.amc.replace(/_MF$/, ""),
      category: titleWord(r.type) || null,
      sub_category: null,
      risk: null,
      open_date: open,
      close_date: close,
      min_investment: r.min,
      min_sip: null,
      scheme_bse_code: null,
      scheme_isin: r.isin,
      sid_url: null,
    });
  }
  return out;
}

/**
 * Owner 2026-12-09 — the NSE NFO open TODAY (IST) with this ISIN, or null. An NSE-only NFO has
 * no BSE code, so purchaseNewOrder buys it straight on NSE; this is the check that it is one.
 */
async function openNfo(isin, { master = nseMaster, now = Date.now() } = {}) {
  const want = s(isin).toUpperCase();
  if (!/^INF[A-Z0-9]{9}$/.test(want)) return null;
  const today = new Date(now + 5.5 * 3600000).toISOString().slice(0, 10);
  return nseNfos(await master()).find((n) => n.scheme_isin === want && n.open_date <= today && today <= n.close_date) || null;
}

async function nseMaster({ post = nsePost, now = Date.now() } = {}) {
  if (cache.rows && now - cache.at < KEEP_MS) return cache.rows;
  if (!cache.inflight) {
    cache.inflight = post("reports/MASTER_DOWNLOAD", { file_type: "SCH" }, { timeout: 120000 })
      .then((text) => (cache = { at: Date.now(), rows: parseMaster(text), inflight: null }).rows)
      .catch((e) => {
        cache.inflight = null;
        if (cache.rows) return cache.rows; // stale beats nothing while BSE is already down
        throw e;
      });
  }
  return cache.inflight;
}

/**
 * The NSE row for a BSE scheme: same ISIN, open for the transaction. NSE lists liquid funds
 * twice (`-L1` = the over-2-lakh settlement variant); the plain code is preferred.
 */
function pickScheme(rows, isin, type = "p") {
  const want = s(isin).toUpperCase();
  const open = (rows || []).filter((r) => r.isin === want && (type === "r" ? r.sell : r.buy));
  return open.find((r) => !/-L\d$/.test(r.code)) || open[0] || null;
}

// ── Orders ────────────────────────────────────────────────────────────────────────────────
/** transaction/NORMAL row from the same normalized order BSE would have received. */
function orderPayload(o, { schemeCode, ucc, euin = "" }) {
  const type = String(o.type || "").toLowerCase();
  const redeem = type === "r";
  const allUnits = !!o.all_units;
  const demat = String(o.phys_or_demat || "").toUpperCase() === "D";
  const dp = demat ? (String(o.depository_acct?.depository || "").toUpperCase().startsWith("N") ? "N" : "C") : "P";
  return {
    order_ref_number: "",
    scheme_code: schemeCode,
    trxn_type: redeem ? "R" : "P",
    buy_sell_type: redeem ? "" : s(o.folio) || o.is_fresh === false ? "ADDITIONAL" : "FRESH",
    client_code: ucc,
    demat_physical: dp,
    order_amount: allUnits ? "" : String(Number(o.amount) || ""),
    folio_no: s(o.folio),
    remarks: "",
    kyc_flag: "Y",
    sub_broker_code: "",
    euin_number: s(euin),
    euin_declaration: yn(s(euin)),
    min_redemption_flag: yn(o.min_redeem_flag),
    dpc_flag: "Y",
    all_units: yn(redeem && allUnits),
    redemption_units: "",
    sub_broker_arn: "",
    bank_ref_no: "",
    account_no: "",
    mobile_no: s(o.mobnum),
    email: s(o.email),
    mandate_id: "",
    filler1: "",
    member_unique_id: s(o.mem_ord_ref_id).slice(0, 20),
  };
}

/** First row of a batch reply, and whether its status field says success. */
function rowResult(reply, listKey, statusKey, remarkKey) {
  const row = (Array.isArray(reply?.[listKey]) ? reply[listKey] : Array.isArray(reply?.reg_data) ? reply.reg_data : [])[0];
  if (!row) throw new NseError("NSE returned no result row", { body: reply });
  const ok = /SUCCESS/i.test(s(row[statusKey]));
  if (!ok) throw new NseError(s(row[remarkKey]) || `NSE ${s(row[statusKey]) || "rejected the request"}`, { body: reply });
  return row;
}

/**
 * Place one purchase/redemption on NSE. Returns the reply in the shape the screens already
 * read from BSE (`data.items[0].id`), tagged `exchange: "NSE"`.
 */
async function placeOrder(o, { isin, ucc, euin = "", post = nsePost, master = nseMaster } = {}) {
  const type = String(o.type || "").toLowerCase();
  if (type !== "p" && type !== "r") throw new NseError("Only purchases and redemptions can fall back to NSE.");
  const scheme = pickScheme(await master({ post }), isin, type);
  if (!scheme) throw new NseError("This scheme is not available on NSE.");
  const reply = await post("transaction/NORMAL", { transaction_details: [orderPayload(o, { schemeCode: scheme.code, ucc, euin })] });
  const row = rowResult(reply, "transaction_details", "trxn_status", "trxn_remark");
  return {
    status: "success",
    exchange: "NSE",
    data: { items: [{ id: s(row.trxn_order_id), mem_ord_ref_id: s(o.mem_ord_ref_id), status: "success", exchange: "NSE", scheme_code: scheme.code, remarks: s(row.trxn_remark) }] },
  };
}

async function cancelOrder({ ucc, orderId, remarks = "Cancelled by investor", post = nsePost }) {
  const reply = await post("cancellation/ORDER_CAN", { can_data: [{ client_code: ucc, order_no: s(orderId), remarks, can_status: "", can_remark: "" }] });
  return rowResult(reply, "can_data", "can_status", "can_remark");
}

/** NETBANKING/UPI payment link for NSE purchase orders, in getPaymentLink's reply shape. */
async function paymentLink({ ucc, orderIds, bank = {}, vpa = "", callbackUrl = "", post = nsePost }) {
  const accountNo = s(bank.account_number || bank.acc_no);
  const ifsc = s(bank.ifsc_code || bank.ifsc).toUpperCase();
  if (!vpa && (!accountNo || !ifsc)) throw new NseError("A bank account with IFSC is needed to pay on NSE.");
  const body = {
    payment_mode: vpa ? "UPI" : "NETBANKING",
    client_code: ucc,
    order_ids: [].concat(orderIds).map(s).join(","),
    bank_account_no: accountNo,
    ifsc,
    ...(vpa ? { vpa } : {}),
    ...(callbackUrl ? { callback_url: callbackUrl } : {}),
  };
  const reply = await post("payments/purchase_payment", body);
  const link = s(reply?.short_url);
  if (!link) throw new NseError(s(reply?.remark) || "NSE returned no payment link", { body: reply });
  return { response: { status: "success", exchange: "NSE", data: { exch_pg_page_link: link, basket_id: s(reply.basket_id) } } };
}

/** ORDER_STATUS rows for these order ids. */
async function orderStatus({ orderIds, post = nsePost }) {
  const today = new Date();
  const iso = (d) => new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
  const reply = await post("reports/ORDER_STATUS", {
    from_date: iso(new Date(today - 6 * 864e5)),
    to_date: iso(today),
    trans_type: "ALL",
    order_type: "ALL",
    sub_order_type: "ALL",
    order_ids: [].concat(orderIds).map(s).join(","),
  });
  return Array.isArray(reply?.report_data) ? reply.report_data : [];
}

// ── SIP ───────────────────────────────────────────────────────────────────────────────────
const FREQ = { M: "MONTHLY", Q: "QUARTERLY", W: "WEEKLY", MONTHLY: "MONTHLY", WEEKLY: "WEEKLY", QUARTERLY: "QUARTERLY", FORTNIGHTLY: "FORTNIGHTLY", DAILY: "DAILY", ANNUALLY: "ANNUAL", ANNUAL: "ANNUAL", "SEMI-ANNUALLY": "SEMI-ANNUAL", "SEMI-ANNUAL": "SEMI-ANNUAL", HALF_YEARLY: "SEMI-ANNUAL" };

function xsipPayload(x, { scheme, ucc, mandateId, memberCode, euin = "" }) {
  const freq = FREQ[s(x.frequency).toUpperCase()] || "MONTHLY";
  return {
    amc_code: scheme.amc,
    sch_code: scheme.code,
    client_code: ucc,
    bank_ref_no: "",
    trans_mode: x.demat ? "D" : "P",
    dp_txn_mode: x.demat ? (s(x.depository).toUpperCase().startsWith("N") ? "N" : "C") : "P",
    start_date: isoToDmy(x.start_date),
    frequency_type: freq,
    frequency_allowed: "1",
    installment_amount: String(Number(x.amount) || ""),
    status: "1",
    member_code: s(memberCode),
    folio_no: s(x.folio),
    sip_remarks: "",
    installment_no: freq === "DAILY" ? "" : String(Number(x.installments) || ""),
    convenience_fee: "",
    xsip_mandate_id: s(mandateId),
    sub_broker_code: "",
    euin_number: s(euin),
    euin_declaration: yn(s(euin)),
    dpc_flag: "Y",
    first_order_today: yn(x.first_order_today),
    isip_mandate: "",
    sub_broker_arn: "",
    end_date: freq === "DAILY" ? isoToDmy(x.end_date) : "",
    primary_holder_mobile: s(x.mobile),
    primary_holder_email: s(x.email),
    step_up_required: "N",
    step_up_start_date: "",
    step_up_end_date: "",
    step_up_frequency: "",
    step_up_amount: "",
    filler_1: "", filler_2: "", filler_3: "", filler_4: "", filler_5: "",
    reg_id: "", reg_status: "", reg_remark: "",
    member_unique_id: s(x.member_ref).slice(0, 20),
  };
}

async function registerXsip(x, { isin, ucc, mandateId, memberCode = process.env.NSE_MEMBER_CODE, euin = "", post = nsePost, master = nseMaster } = {}) {
  if (!s(mandateId)) throw new NseError("An NSE mandate is needed before a SIP can be registered on NSE.");
  const scheme = pickScheme(await master({ post }), isin, "p");
  if (!scheme) throw new NseError("This scheme is not available on NSE.");
  const reply = await post("registration/product/XSIP", { reg_data: [xsipPayload(x, { scheme, ucc, mandateId, memberCode, euin })] });
  const row = rowResult(reply, "reg_data", "reg_status", "reg_remark");
  return { status: "success", exchange: "NSE", data: { reg_id: s(row.reg_id), scheme_code: scheme.code } };
}

async function cancelXsip({ ucc, regNo, reason = "13:Cancelled by investor", post = nsePost }) {
  const reply = await post("cancellation/XSIP_CAN", { can_data: [{ client_code: ucc, xsip_reg_no: s(regNo), remarks: reason, can_status: "", can_remark: "" }] });
  return rowResult(reply, "can_data", "can_status", "can_remark");
}

/** pause=true pauses the next two instalments; pause=false resumes. */
async function pauseXsip({ regNo, pause = true, effectiveDate, post = nsePost }) {
  const reply = await post("registration/XSIP_PAUSE", { pause_data: [{ sip_reg_no: s(regNo), effective_date: isoToDmy(effectiveDate), pause_flag: yn(pause), remarks: "" }] });
  return rowResult(reply, "pause_data", "pause_status", "pause_remark");
}

// ── Mandates ──────────────────────────────────────────────────────────────────────────────
async function registerMandate({ ucc, amount, bank = {}, startDate, endDate, eNach = true, memberRef = "", post = nsePost }) {
  const reply = await post("registration/product/MANDATE", {
    reg_data: [{
      client_code: ucc,
      amount: String(Number(amount) || ""),
      mandate_type: eNach ? "E" : "X",
      account_no: s(bank.account_number || bank.acc_no),
      ac_type: s(bank.acc_type) || "SB",
      ifsc_code: s(bank.ifsc_code || bank.ifsc).toUpperCase(),
      micr_no: "",
      start_date: isoToDmy(startDate) || dmy(),
      end_date: isoToDmy(endDate),
      registration_date: "",
      member_mandate_no: s(memberRef).slice(0, 20),
    }],
  });
  const row = rowResult(reply, "reg_data", "reg_status", "reg_remark");
  return { mandateId: s(row.reg_id) };
}

/** Short link the investor opens to authorise something (MANDATE_AUTH, XSIP_REG, CL_ACT…). */
async function authLink({ productType, productRefId, post = nsePost }) {
  const reply = await post("reports/GET_LINK", { productType, productRefId: s(productRefId) });
  if (s(reply?.errorMessage)) throw new NseError(s(reply.errorMessage), { body: reply });
  const link = s(reply?.firstHolderLink);
  if (!link) throw new NseError("NSE returned no authorisation link", { body: reply });
  return link;
}

async function mandateStatus({ ucc, mandateId, post = nsePost }) {
  const reply = await post("reports/MANDATE_STATUS", { client_code: ucc, mandate_id: s(mandateId) });
  return Array.isArray(reply?.report_data) ? reply.report_data : [];
}

// ── UCC (183-column registration) ─────────────────────────────────────────────────────────
const UCC_KEYS = "client_code primary_holder_first_name primary_holder_middle_name primary_holder_last_name tax_status gender primary_holder_dob_incorporation occupation_code holding_nature second_holder_first_name second_holder_middle_name second_holder_last_name third_holder_first_name third_holder_middle_name third_holder_last_name second_holder_dob third_holder_dob guardian_first_name guardian_middle_name guardian_last_name guardian_dob primary_holder_pan_exempt second_holder_pan_exempt third_holder_pan_exempt guardian_pan_exempt primary_holder_pan second_holder_pan third_holder_pan guardian_pan primary_holder_exempt_category second_holder_exempt_category third_holder_exempt_category guardian_exempt_category client_type pms default_dp cdsl_dpid cdslcltid cmbp_id nsdldpid nsdlcltid account_type_1 account_no_1 micr_no_1 ifsc_code_1 default_bank_flag_1 account_type_2 account_no_2 micr_no_2 ifsc_code_2 default_bank_flag_2 account_type_3 account_no_3 micr_no_3 ifsc_code_3 default_bank_flag_3 account_type_4 account_no_4 micr_no_4 ifsc_code_4 default_bank_flag_4 account_type_5 account_no_5 micr_no_5 ifsc_code_5 default_bank_flag_5 cheque_name div_pay_mode address_1 address_2 address_3 city state pincode country resi_phone resi_fax office_phone office_fax email communication_mode foreign_address_1 foreign_address_2 foreign_address_3 foreign_address_city foreign_address_pincode foreign_address_state foreign_address_country foreign_address_resi_phone foreign_address_fax foreign_address_off_phone foreign_address_off_fax indian_mobile_no primary_holder_kyc_type primary_holder_ckyc_number second_holder_kyc_type second_holder_ckyc_number third_holder_kyc_type third_holder_ckyc_number guardian_kyc_type guardian_ckyc_number primary_holder_kra_exempt_ref_no second_holder_kra_exempt_ref_no third_holder_kra_exempt_ref_no guardian_exempt_ref_no aadhaar_updated mapin_id paperless_flag lei_no lei_validity mobile_declaration_flag email_declaration_flag second_holder_email second_holder_email_declaration second_holder_mobile second_holder_mobile_declaration third_holder_email third_holder_email_declaration third_holder_mobile third_holder_mobile_declaration guardian_relation nomination_opt nomination_authentication nominee_1_name nominee_1_relationship nominee_1_applicable nominee_1_minor_flag nominee_1_dob nominee_1_guardian nominee_1_guardian_pan nominee_1_identity_type nominee_1_identity_number nominee_1_email nominee_1_mobile nominee_1_address1 nominee_1_address2 nominee_1_address3 nominee_1_city nominee_1_pin nominee_1_country nominee_2_name nominee_2_relationship nominee_2_applicable nominee_2_dob nominee_2_minor_flag nominee_2_guardian nominee_2_guardian_pan nominee_2_identity_type nominee_2_identity_number nominee_2_email nominee_2_mobile nominee_2_address1 nominee_2_address2 nominee_2_address3 nominee_2_city nominee_2_pin nominee_2_country nominee_3_name nominee_3_relationship nominee_3_applicable nominee_3_dob nominee_3_minor_flag nominee_3_guardian nominee_3_guardian_pan nominee_3_identity_type nominee_3_identity_number nominee_3_email nominee_3_mobile nominee_3_address1 nominee_3_address2 nominee_3_address3 nominee_3_city nominee_3_pin nominee_3_country nominee_soa".split(" ");

const GENDER = { M: "MALE", F: "FEMALE", O: "OTHER", T: "TRANSGENDER", MALE: "MALE", FEMALE: "FEMALE" };

/**
 * One individual, single holding — the same investor addUcc registers at BSE (same client
 * code, so one UCC means the same person on both exchanges). `u` is addUcc's own input:
 * { client_code, first_name, middle_name, last_name, dob (YYYY-MM-DD), gender, mobile, email,
 *   pan, dp_id, client_id, address {line1,line2,line3,city,state,pincode}, bank {acc_no,ifsc,acc_type} }.
 * Every one of the 175 keys is sent, blank when unused, as NSE's sample does.
 */
function uccPayload(u) {
  const row = Object.fromEntries(UCC_KEYS.map((k) => [k, ""]));
  const a = u.address || {};
  const b = u.bank || {};
  const demat = !!(s(u.dp_id) && s(u.client_id));
  return Object.assign(row, {
    client_code: s(u.client_code),
    primary_holder_first_name: s(u.first_name).toUpperCase(),
    primary_holder_middle_name: s(u.middle_name).toUpperCase(),
    primary_holder_last_name: s(u.last_name).toUpperCase(),
    tax_status: "INDIVIDUAL",
    gender: GENDER[s(u.gender).toUpperCase()] || "",
    primary_holder_dob_incorporation: isoToDmy(u.dob),
    occupation_code: s(u.occupation).toUpperCase() || "SERVICE",
    holding_nature: "SINGLE",
    primary_holder_pan_exempt: "NO",
    primary_holder_pan: s(u.pan).toUpperCase(),
    client_type: demat ? "DEMAT" : "NON DEMAT",
    pms: "NO",
    default_dp: demat ? "CDSL" : "PHYS",
    cdsl_dpid: demat ? s(u.dp_id) : "",
    cdslcltid: demat ? s(u.client_id) : "",
    account_type_1: s(b.acc_type) || "SB",
    account_no_1: s(b.acc_no),
    ifsc_code_1: s(b.ifsc).toUpperCase(),
    default_bank_flag_1: "YES",
    div_pay_mode: "02",
    address_1: s(a.line1),
    address_2: s(a.line2),
    address_3: s(a.line3),
    city: s(a.city).toUpperCase(),
    state: s(a.state).toUpperCase(),
    pincode: s(a.pincode),
    country: "INDIA",
    email: s(u.email),
    communication_mode: "ELECTRONIC",
    indian_mobile_no: s(u.mobile).replace(/\D/g, "").slice(-10),
    primary_holder_kyc_type: "KRA COMPLIANT",
    paperless_flag: "Paperless",
    mobile_declaration_flag: "Self",
    email_declaration_flag: "Self",
    nomination_opt: "N",
  });
}

async function registerUcc(u, { post = nsePost } = {}) {
  const reply = await post("registration/CLIENTCOMMON183", { reg_details: [uccPayload(u)] });
  const row = rowResult(reply, "reg_details", "reg_status", "reg_remark");
  return { ok: true, reg_id: s(row.reg_id) };
}

/**
 * Did the request certainly NOT reach BSE? Only then may the same order go to NSE — an order
 * BSE took whose reply was lost, sent again on NSE, is the investor paying twice.
 *   - BSE's gateway answering 502/503 (its page, which the SDK returns as a string): the
 *     gateway had no upstream to hand it to.
 *   - The connection never opening (refused, no DNS).
 * Not a fallback: no reply at all, a timeout, or a 504 — BSE may have placed it. Nor any JSON
 * body: success or rejection, BSE answered, and its answer stands.
 */
const NEVER_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);
const bseUnavailable = (reply) =>
  typeof reply === "string" && /50[23]|bad gateway|service (temporarily )?unavailable/i.test(reply) && !/504|time-?out/i.test(reply);
const bseNeverConnected = (error) => !error?.response && NEVER_CONNECTED.has(String(error?.code || ""));

module.exports = {
  nseMaster,
  nseNfos,
  openNfo,
  parseMaster,
  pickScheme,
  orderPayload,
  placeOrder,
  cancelOrder,
  paymentLink,
  orderStatus,
  xsipPayload,
  registerXsip,
  cancelXsip,
  pauseXsip,
  registerMandate,
  authLink,
  mandateStatus,
  uccPayload,
  registerUcc,
  bseUnavailable,
  bseNeverConnected,
  UCC_KEYS,
  _reset: () => (cache = { at: 0, rows: null, inflight: null }),
};
