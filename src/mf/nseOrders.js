// QA B3 — NSE NMF II as the fallback exchange: payloads and reply parsing, kept apart from
// the HTTP client (nse.js) so every shape here is unit-testable without NSE.
//
// Field names are from NSEMF_API_Details v1.9.8, codes from NSE_MF_WebfileStructure. NSE has NO
// test server (UAT rejects our credentials) and every write is real, so nothing below that
// WRITES has been run against NSE yet — only MASTER_DOWNLOAD and the client report (read-only)
// have. Unverified, and the first live write will settle them:
//   - UCC: the API document's own sample contradicts its field list (state "MAHARASHTRA" in a
//     5-character field, pan_exempt "NO" in a 1-character one). We send the code tables' values.
//   - euin_declaration: the spec says the EUIN is required when the declaration is Y, so
//     execution-only (no EUIN) is sent as N — the opposite of BSE's euin_flag.
const { isIP } = require("net");
const { nsePost, NseError } = require("./nse");
const { investorMobile, normalizeMobile } = require("./order");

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
const notSent = (message) => new NseError(message, { notSent: true });

/** Exchange text as an investor may read it: it never names the exchange, or a host. */
const neutral = (text) =>
  s(text).replace(/^NSE unreachable:.*$/s, "The exchange did not answer. Please try again.").replace(/^(NSE|BSE)\b/i, "The exchange").replace(/\b(NSE|BSE)\b/gi, "the exchange");

/** No real answer (no reply, an HTML page, a 5xx, no result row): NSE may have done it all the same. */
const lostReply = (e) => !e.notSent && (!e.body || typeof e.body === "string" || e.status >= 500);

/** What the investor is told about an order NSE did not confirm. */
const orderProblem = (e) =>
  e.notSent ? `No order was placed: ${neutral(e.message)}`
  : lostReply(e) ? "The exchange did not confirm this order. It may still have been placed, so please do not place it again. Check with support first."
  : `The exchange did not accept the order: ${neutral(e.message)}`;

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

/** The master, for an order: failing to read it means nothing was sent. */
const masterRows = (master, post) => master({ post }).catch((e) => { throw notSent(e.message); });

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
  // No body on the error: without a result nobody knows what NSE did (see lostReply).
  if (!row || !s(row[statusKey])) throw new NseError("NSE returned no result");
  const ok = /SUCCESS/i.test(s(row[statusKey]));
  if (!ok) throw new NseError(s(row[remarkKey]) || `NSE ${s(row[statusKey])}`, { body: reply });
  return row;
}

/** The order NSE took although its reply was lost, by our own reference. Null when it is not there (yet). */
async function findOrder(ref, ucc, { post }) {
  if (!ref) return null;
  const day = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
  const body = { from_date: day, to_date: day, trans_type: "ALL", order_type: "ALL", sub_order_type: "ALL", member_unique_ids: ref };
  const reply = await post("reports/ORDER_STATUS", body, { timeout: 10000 });
  const rows = (Array.isArray(reply?.report_data) ? reply.report_data : []).filter((r) => s(r.member_unique_id) === ref && s(r.client_code) === ucc);
  return rows.length === 1 && s(rows[0].order_status).toUpperCase() === "VALID" && s(rows[0].order_id)
    ? { trxn_order_id: rows[0].order_id, trxn_remark: rows[0].order_remark }
    : null;
}

/**
 * Place one purchase/redemption on NSE. Returns the reply in the shape the screens already
 * read from BSE (`data.items[0].id`), tagged `exchange: "NSE"`.
 */
async function placeOrder(o, { isin, ucc, euin = "", post = nsePost, master = nseMaster } = {}) {
  const type = String(o.type || "").toLowerCase();
  if (type !== "p" && type !== "r") throw notSent("Only purchases and redemptions can fall back to NSE.");
  const scheme = pickScheme(await masterRows(master, post), isin, type);
  if (!scheme) throw notSent("This scheme is not available on NSE.");
  const order = orderPayload({ ...o, phys_or_demat: "P" }, { schemeCode: scheme.code, ucc, euin });
  let row;
  try {
    row = rowResult(await post("transaction/NORMAL", { transaction_details: [order] }), "transaction_details", "trxn_status", "trxn_remark");
  } catch (e) {
    row = lostReply(e) ? await findOrder(order.member_unique_id, ucc, { post }).catch(() => null) : null;
    if (!row) throw e;
  }
  return {
    status: "success",
    exchange: "NSE",
    data: { items: [{ id: s(row.trxn_order_id), mem_ord_ref_id: s(o.mem_ord_ref_id), status: "success", exchange: "NSE", scheme_code: scheme.code, remarks: s(row.trxn_remark) }] },
  };
}

/**
 * Client 2027-01-01 — NSE is the admin's primary exchange: placeOrder after two read-only checks
 * (this client is active on NSE, and NSE has the scheme). A failed check throws with `notSent`,
 * so the caller may use BSE. Once the order itself is posted no error carries it: a refusal is an
 * answer, and a lost reply may be a placed order.
 */
async function placeFirst(o, { isin, ucc, euin = "", post = nsePost, master = nseMaster } = {}) {
  const [client, rows] = await Promise.all([clientStatus(ucc, { post }), master({ post })]).catch((e) => {
    throw notSent(e.message);
  });
  if (client.status !== "active") throw notSent("Your account is not active on NSE yet.");
  if (!pickScheme(rows, isin, o.type)) throw notSent("This scheme is not available on NSE.");
  return placeOrder(o, { isin, ucc, euin, post, master: async () => rows });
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
  if (!s(mandateId)) throw notSent("An NSE mandate is needed before a SIP can be registered on NSE.");
  const scheme = pickScheme(await masterRows(master, post), isin, "p");
  if (!scheme) throw notSent("This scheme is not available on NSE.");
  const reply = await post("registration/product/XSIP", { reg_data: [xsipPayload({ ...x, demat: false }, { scheme, ucc, mandateId, memberCode, euin })] });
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
      ac_type: s(bank.account_type || bank.acc_type) || "SB",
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
  const reply = await post("reports/GET_LINK", { productType, productRefId: s(productRefId) }, { timeout: 10000 });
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

const GENDER = { M: "M", F: "F", O: "O", T: "T", MALE: "M", FEMALE: "F", OTHER: "O", TRANSGENDER: "T" };

// The KYC form's occupations: [UCC occupation code, FATCA occupation code, FATCA type]. The UCC
// and FATCA tables are separate; only FATCA splits service into private (41) and government (44).
const OCCUPATION = {
  STUDENT: ["07", "07", "O"],
  EMPLOYED: ["02", "02", "S"],
  "PRIVATE SECTOR EMPLOYEE": ["02", "41", "S"],
  "GOVERNMENT EMPLOYEE": ["02", "44", "S"],
  "SELF-EMPLOYED": ["01", "01", "B"],
  FREELANCER: ["01", "01", "B"],
  PROFESSIONAL: ["03", "03", "S"],
  AGRICULTURE: ["04", "04", "S"],
  "BUSINESS OWNER": ["01", "01", "B"],
  HOMEMAKER: ["06", "06", "O"],
  RETIRED: ["05", "05", "O"],
};
/** Anything else the investor answered is "others"; no answer stays blank. */
const occupationOf = (v) => OCCUPATION[s(v).toUpperCase()] || (s(v) ? ["08", "08", "O"] : ["", "", ""]);

// NSE's STATE MASTER, by name without spaces or punctuation, plus the spellings in everyday use.
// JM is Jammu & Kashmir and JK is Jharkhand. Ladakh, and Dadra/Daman as one merged territory, are
// not in NSE's table, so they are refused rather than guessed.
const STATE = {
  ANDAMANANDNICOBAR: "AN", ANDAMANANDNICOBARISLANDS: "AN", ANDHRAPRADESH: "AP", ARUNACHALPRADESH: "AR", ASSAM: "AS", BIHAR: "BH", CHANDIGARH: "CH",
  CHHATTISGARH: "CG", CHATTISGARH: "CG", DADRAANDNAGARHAVELI: "DN", DAMANANDDIU: "DD", GOA: "GO", GUJARAT: "GU", HARYANA: "HA", HIMACHALPRADESH: "HP",
  JAMMUANDKASHMIR: "JM", JHARKHAND: "JK", KARNATAKA: "KA", KERALA: "KE", LAKSHADWEEP: "LD", MAHARASHTRA: "MA", MADHYAPRADESH: "MP", MANIPUR: "MN",
  MEGHALAYA: "ME", MIZORAM: "MI", NAGALAND: "NA", DELHI: "ND", NEWDELHI: "ND", NCTOFDELHI: "ND", ODISHA: "OR", ORISSA: "OR", PONDICHERRY: "PO", PUDUCHERRY: "PO",
  PUNJAB: "PU", RAJASTHAN: "RA", SIKKIM: "SI", TAMILNADU: "TN", TELANGANA: "TG", TRIPURA: "TR", UTTARPRADESH: "UP", UTTARAKHAND: "UL", UTTARANCHAL: "UL", WESTBENGAL: "WB",
};
function stateCode(name) {
  const code = STATE[s(name).toUpperCase().replace(/&/g, "AND").replace(/[^A-Z]/g, "")];
  if (!code) throw new NseError(s(name) ? `The exchange does not list the state "${s(name)}". Please check the state in your address.` : "The state is missing from your address.");
  return code;
}

// The investor's FATCA answers: what to call each one, and what a usable answer looks like.
const FATCA_ANSWERS = {
  birth_place: ["place of birth", /\S/],
  birth_country: ["country of birth", /^[A-Z]{2}$/],
  wealth_source: ["source of wealth", /^0[1-8]$/],
  income_slab: ["yearly income", /^3[1-6]$/],
  pep: ["political exposure", /^[YRN]$/],
};

/**
 * uccPayload's input, from an investor record in Laravel's investor-data shape.
 * No demat on purpose: the KYC page makes up a dp_id/client_id when the investor has none and
 * stores it, so a stored number cannot be trusted. NSE accounts open as non-demat (units in the
 * folio), and placeOrder/registerXsip order the same way.
 */
function uccInput(inv, ucc) {
  const p = inv?.profile || {};
  const [first = "", ...rest] = String(inv?.name || p.fname || "").trim().split(/\s+/);
  const banks = inv?.bank_accounts?.length ? inv.bank_accounts.slice(0, 5) : [{}]; // the default one first
  return {
    client_code: ucc,
    first_name: first,
    middle_name: rest.slice(0, -1).join(" "),
    last_name: rest[rest.length - 1] || "",
    dob: p.dob,
    gender: p.gender,
    occupation: p.occupation,
    pan: p.pan_number,
    mobile: investorMobile(inv) || "",
    email: inv?.email,
    // NSE wants all three address lines; the form often has only the first.
    address: { line1: p.address_line1, line2: p.address_line2 || p.city, line3: p.state, city: p.city, state: p.state, pincode: p.pincode },
    banks: banks.map((b) => ({ acc_no: b.account_number, ifsc: b.ifsc_code, acc_type: b.account_type, micr: b.micr_no })),
    cheque_name: banks[0].cheque_name,
    div_pay_mode: banks[0].div_pay_mode,
    nominees: inv?.nominees || [],
    fatca: Object.fromEntries([...Object.keys(FATCA_ANSWERS), "fatca_declared_at", "fatca_declared_ip"].map((k) => [k, p[k]])),
  };
}

/** "YYYY-MM-DD", a day that exists and has passed. */
const pastDay = (v) => {
  const t = Date.parse(`${s(v).slice(0, 10)}T00:00:00Z`);
  return t < Date.now() && new Date(t).toISOString().slice(0, 10) === s(v).slice(0, 10);
};
// NSE takes 120 characters a line; DigiLocker gives the whole address as one line, often longer.
// The rest moves to line 2, broken at a comma or space. Nothing is cut off.
const addressLines = (a) => {
  const line = s(a?.line1);
  if (line.length <= 120) return [line, s(a?.line2)];
  const head = line.slice(0, 120);
  const at = Math.max(head.lastIndexOf(","), head.lastIndexOf(" ")) + 1 || 120;
  return [line.slice(0, at).replace(/[,\s]+$/, ""), [line.slice(at).trim(), s(a.line2)].filter(Boolean).join(", ")];
};
// NOMINEE AND GUARDIAN RELATIONSHIP in NSE_MF_WebfileStructure: 01 to 22, in this order.
const RELATION = Object.fromEntries(
  "AUNT|BROTHER-IN-LAW|BROTHER|DAUGHTER|DAUGHTER-IN-LAW|FATHER|FATHER-IN-LAW|GRAND DAUGHTER|GRAND FATHER|GRAND MOTHER|GRAND SON|MOTHER-IN-LAW|MOTHER|NEPHEW|NIECE|SISTER|SISTER-IN-LAW|SON|SON-IN-LAW|SPOUSE|UNCLE|OTHERS"
    .split("|").map((name, i) => [name, String(i + 1).padStart(2, "0")])
);
RELATION.OTHER = RELATION.OTHERS; // what the Profile page saves
const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
const ID_NUMBER = { 1: PAN, 2: /^\d{4}$/, 3: /^[A-Z0-9 /-]{5,30}$/i, 4: /^[A-Z0-9 /-]{5,30}$/i };
const isMinor = (dob) => {
  const [d, m, y] = dmy().split("/");
  return s(dob).slice(0, 10) > `${y - 18}-${m}-${d}`;
};
/**
 * The nomination fields, and what is missing from them. No nominee on file: nomination "N".
 * v1.9.8 rules (client, 2027-01-01): name, relationship, share and minor flag are mandatory; id,
 * contact and address are optional, checked only when given. The date of birth is always asked:
 * the minor flag comes from it. "O": the investor confirms by OTP when approving the account.
 */
function nomination(u) {
  const list = u.nominees || [];
  if (!list.length) return { fields: { nomination_opt: "N" }, bad: [] };
  const bad = [];
  if (list.length > 3) bad.push("nominees (3 at most)");
  if (list.reduce((sum, n) => sum + Number(n.percentage), 0) !== 100) bad.push("nominee shares (they must add up to 100%; change them in your Profile)");
  const fields = { nomination_opt: "Y", nomination_authentication: "O", nominee_soa: "N" };
  list.slice(0, 3).forEach((n, i) => {
    const minor = isMinor(n.dob);
    const need = (label, ok) => ok || bad.push(`nominee's ${label}`);
    need("name", /^[A-Z][A-Z .']{1,39}$/i.test(s(n.name)));
    need("relationship", RELATION[s(n.relation).toUpperCase()]);
    need("date of birth", pastDay(n.dob));
    need("ID", s(n.id_type) ? ID_NUMBER[n.id_type]?.test(s(n.id_number)) : !s(n.id_number));
    need("mobile number", /^([6-9]\d{9})?$/.test(s(n.mobile)));
    need("email", /^([^\s@]+@[^\s@]+\.[^\s@]+)?$/.test(s(n.email)));
    need("address", n.same_address || (s(n.address).length <= 120 && /^([1-9]\d{5})?$/.test(s(n.pincode))));
    if (minor) need("guardian name and PAN", s(n.guardian_name) && PAN.test(s(n.guardian_pan)));
    // The webfile document's own words for "lives with the first holder".
    const address = n.same_address ? "Same address of First Holder" : s(n.address);
    const row = {
      name: s(n.name).toUpperCase(),
      relationship: RELATION[s(n.relation).toUpperCase()],
      applicable: String(Number(n.percentage)),
      minor_flag: yn(minor),
      dob: isoToDmy(n.dob),
      guardian: minor ? s(n.guardian_name).toUpperCase() : "",
      guardian_pan: minor ? s(n.guardian_pan) : "",
      identity_type: s(n.id_type),
      identity_number: s(n.id_number),
      email: s(n.email),
      mobile: s(n.mobile),
      address1: address.slice(0, 40).trim(),
      address2: address.slice(40, 80).trim(),
      address3: address.slice(80).trim(),
      city: s(n.same_address ? u.address?.city : n.city).toUpperCase(),
      pin: s(n.same_address ? u.address?.pincode : n.pincode),
      country: address || s(n.city) || s(n.pincode) ? "INDIA" : "",
    };
    for (const [k, v] of Object.entries(row)) fields[`nominee_${i + 1}_${k}`] = v;
  });
  return { fields, bad: [...new Set(bad)] };
}
// Up to five banks; the first is the default one.
const banksOf = (u) => u.banks || [u.bank || {}];
// What NSE needs to register the account, and what a usable value looks like.
const UCC_ANSWERS = [
  ["client code", (u) => /^[A-Z0-9]{1,10}$/i.test(s(u.client_code))],
  ["gender", (u) => GENDER[s(u.gender).toUpperCase()]],
  ["PAN", (u) => /^[A-Z]{3}P[A-Z]\d{4}[A-Z]$/i.test(s(u.pan))],
  ["bank account number", (u) => banksOf(u).every((b) => /^\d{9,18}$/.test(s(b.acc_no)))],
  ["bank IFSC", (u) => banksOf(u).every((b) => /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(s(b.ifsc)))],
  ["date of birth", (u) => pastDay(u.dob)],
  ["mobile number", (u) => normalizeMobile(u.mobile)],
  ["email", (u) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s(u.email)) && s(u.email).length <= 50],
  ["address", (u) => s(u.address?.line1) && addressLines(u.address).every((l) => l.length <= 120)],
  ["city", (u) => s(u.address?.city)],
  ["pincode", (u) => /^[1-9]\d{5}$/.test(s(u.address?.pincode))],
];

/**
 * One individual, single holding — the same investor addUcc registers at BSE (same client
 * code, so one UCC means the same person on both exchanges). `u` is addUcc's own input:
 * { client_code, first_name, middle_name, last_name, dob (YYYY-MM-DD), gender, mobile, email,
 *   pan, dp_id, client_id, address {line1,line2,line3,city,state,pincode}, bank {acc_no,ifsc,acc_type} }.
 * Every one of the 175 keys is sent, blank when unused, as NSE's sample does.
 * Throws, naming the fields, when an answer is missing or unusable: nothing half-filled is sent.
 */
function uccPayload(u) {
  const row = Object.fromEntries(UCC_KEYS.map((k) => [k, ""]));
  const a = u.address || {};
  const [address_1, address_2] = addressLines(a);
  const demat = !!(s(u.dp_id) && s(u.client_id));
  const nominees = nomination(u);
  const bad = [...UCC_ANSWERS.filter(([, ok]) => !ok(u)).map(([label]) => label), ...nominees.bad];
  if (bad.length) throw new NseError(`Please complete or correct these in your KYC: ${bad.join(", ")}.`);
  return Object.assign(row, {
    client_code: s(u.client_code),
    primary_holder_first_name: s(u.first_name).toUpperCase(),
    primary_holder_middle_name: s(u.middle_name).toUpperCase(),
    primary_holder_last_name: s(u.last_name).toUpperCase(),
    tax_status: "01",
    gender: GENDER[s(u.gender).toUpperCase()],
    primary_holder_dob_incorporation: isoToDmy(u.dob),
    occupation_code: occupationOf(u.occupation)[0],
    holding_nature: "SI",
    primary_holder_pan_exempt: "N",
    primary_holder_pan: s(u.pan).toUpperCase(),
    client_type: demat ? "D" : "P",
    pms: "N",
    default_dp: demat ? "CDSL" : "",
    cdsl_dpid: demat ? s(u.dp_id) : "",
    cdslcltid: demat ? s(u.client_id) : "",
    ...Object.assign({}, ...banksOf(u).map((b, i) => ({
      [`account_type_${i + 1}`]: s(b.acc_type) || "SB",
      [`account_no_${i + 1}`]: s(b.acc_no),
      [`micr_no_${i + 1}`]: s(b.micr),
      [`ifsc_code_${i + 1}`]: s(b.ifsc).toUpperCase(),
      [`default_bank_flag_${i + 1}`]: i ? "N" : "Y",
    }))),
    cheque_name: s(u.cheque_name),
    div_pay_mode: s(u.div_pay_mode) || "02", // direct credit
    address_1,
    address_2,
    address_3: s(a.line3),
    city: s(a.city).toUpperCase(),
    state: stateCode(a.state),
    pincode: s(a.pincode),
    country: "INDIA", // NSE refuses the COUNTRY MASTER code here (live 2027-01-02)
    email: s(u.email),
    communication_mode: "E",
    indian_mobile_no: normalizeMobile(u.mobile),
    primary_holder_kyc_type: "K",
    paperless_flag: "Z",
    mobile_declaration_flag: "SE",
    email_declaration_flag: "SE",
    ...nominees.fields,
  });
}

async function registerUcc(u, { post = nsePost } = {}) {
  const reply = await post("registration/CLIENTCOMMON183", { reg_details: [uccPayload(u)] }, { timeout: 20000 });
  const row = rowResult(reply, "reg_details", "reg_status", "reg_remark");
  return { ok: true, reg_id: s(row.reg_id) };
}

// ── FATCA and eLOG: NSE checks both before it takes a non-demat order ─────────────────────
const FATCA_KEYS = "pan_rp pekrn inv_name dob fr_name sp_name tax_status data_src addr_type po_bir_inc co_bir_inc tax_res1 tpin1 id1_type tax_res2 tpin2 id2_type tax_res3 tpin3 id3_type tax_res4 tpin4 id4_type srce_wealt corp_servs inc_slab net_worth nw_date pep_flag occ_code occ_type exemp_code ffi_drnfe giin_no spr_entity giin_na giin_exemc nffe_catg act_nfe_sc nature_bus rel_listed exch_name ubo_appl ubo_count ubo_name ubo_pan ubo_nation ubo_add1 ubo_add2 ubo_add3 ubo_city ubo_pin ubo_state ubo_cntry ubo_add_ty ubo_ctr ubo_tin ubo_id_ty ubo_cob ubo_dob ubo_gender ubo_fr_nam ubo_occ ubo_occ_ty ubo_tel ubo_mobile ubo_code ubo_hol_pc sdf_flag ubo_df aadhaar_rp new_change log_name filler1 filler2".split(" ");

/**
 * registration/FATCA row for an individual who declared tax residency in India only. Throws,
 * naming what is missing, when the investor has not answered: an answer is never filled in.
 */
function fatcaPayload(u) {
  const f = u.fatca || {};
  const missing = Object.entries(FATCA_ANSWERS).filter(([k, [, ok]]) => !ok.test(s(f[k]).toUpperCase())).map(([, [label]]) => label);
  const [, occCode, occType] = occupationOf(u.occupation);
  if (!occCode) missing.push("occupation");
  if (!s(f.fatca_declared_at)) missing.push("tax residency declaration");
  if (missing.length) throw new NseError(`Your account cannot be opened until you complete these in your KYC: ${missing.join(", ")}.`);
  const pan = s(u.pan).toUpperCase();
  const name = [u.first_name, u.middle_name, u.last_name].map(s).filter(Boolean).join(" ").toUpperCase();
  return Object.assign(Object.fromEntries(FATCA_KEYS.map((k) => [k, ""])), {
    pan_rp: pan,
    inv_name: name.slice(0, 70),
    dob: isoToDmy(u.dob),
    tax_status: "01",
    data_src: "E",
    addr_type: "1", // residential or business: the form does not ask which
    po_bir_inc: s(f.birth_place).toUpperCase(),
    co_bir_inc: s(f.birth_country).toUpperCase(),
    tax_res1: "IN",
    tpin1: pan,
    id1_type: "C", // PAN card
    srce_wealt: s(f.wealth_source),
    inc_slab: s(f.income_slab),
    pep_flag: s(f.pep).toUpperCase(),
    occ_code: occCode,
    occ_type: occType,
    exch_name: "O",
    ubo_appl: "N",
    sdf_flag: "Y",
    ubo_df: "N",
    log_name: name.slice(0, 30),
  });
}

/** registration/eLOG body: where and when the investor made the declaration, as Laravel recorded it. */
function elogPayload(u) {
  const ip = s(u.fatca?.fatca_declared_ip);
  const at = s(u.fatca?.fatca_declared_at);
  // Without an offset the time would be read in this server's own timezone.
  const ms = /(Z|[+-]\d{2}:?\d{2})$/i.test(at) ? Date.parse(at) : NaN;
  if (!isIP(ip) || Number.isNaN(ms)) throw new NseError("The record of your tax declaration is incomplete. Please submit the declaration again in your KYC.");
  const [y, m, d, time] = new Date(ms + 5.5 * 3600000).toISOString().slice(0, 19).split(/[-T]/);
  const month = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ")[m - 1];
  return {
    client_code: s(u.client_code),
    primary_holder_pan: s(u.pan).toUpperCase(),
    primary_holder_ip_address: ip,
    primary_holder_log_date: `${d}-${month}-${y.slice(2)} ${time}`,
    second_holder_pan: "", second_holder_ip_address: "", second_holder_log_date: "",
    third_holder_pan: "", third_holder_ip_address: "", third_holder_log_date: "",
  };
}

async function uploadFatca(u, { post = nsePost } = {}) {
  const reply = await post("registration/FATCA", { reg_details: [fatcaPayload(u)] }, { timeout: 10000 });
  return rowResult(reply, "reg_details", "reg_status", "reg_remark");
}

/** eLOG answers one flat object, not a list: elog_status 100 = uploaded, 101 = failed. */
async function uploadElog(u, { post = nsePost } = {}) {
  const reply = await post("registration/eLOG", elogPayload(u), { timeout: 10000 });
  if (s(reply?.elog_status) !== "100") throw new NseError(s(reply?.elog_status_message) || "NSE did not accept the eLOG", { body: reply });
  return reply;
}

/** Why this account cannot be opened yet ("" when it can): the payloads themselves refuse. */
function accountProblem(u) {
  try {
    fatcaPayload(u);
    elogPayload(u);
    uccPayload(u);
    return "";
  } catch (e) {
    return e.message;
  }
}

/**
 * NSE's own record of a client code (CLIENT_DETAIL_REPORT, read-only):
 * { status: "active" | "pending" | "missing", message, pan }. Throws when NSE did not answer.
 * NSE calls a new account "Inactive" until its remediation (FATCA, investor approval) is done.
 */
async function clientStatus(ucc, { post = nsePost } = {}) {
  const dash = (t) => dmy(t).replace(/\//g, "-");
  const now = Date.now();
  let reply;
  try {
    // The dates are mandatory but ignored once a client code is given.
    reply = await post("reports/CLIENT_DETAIL_REPORT", { from_date: dash(now - 6 * 86400000), to_date: dash(now), client_code: ucc }, { timeout: 8000 });
  } catch (e) {
    if (e.body && /no (record|data)|not (found|exist)/i.test(e.message)) return { status: "missing", message: "", pan: "" };
    throw e;
  }
  // Success with nothing in the report: NSE has no such client.
  if (/^s/i.test(s(reply?.response_status)) && !reply.report_data) return { status: "missing", message: "", pan: "" };
  if (!Array.isArray(reply?.report_data)) throw new NseError("NSE returned no client report", { body: reply });
  const row = reply.report_data.find((r) => s(r.client_code) === ucc);
  if (!row) return { status: "missing", message: "", pan: "" };
  const active = s(row.ucc_status).toUpperCase() === "ACTIVE";
  return { status: active ? "active" : "pending", message: active ? "" : s(row.ucc_remediation).replace(/^-$/, ""), pan: s(row.primary_holder_pan).toUpperCase() };
}

/** The link the investor opens to approve their NSE account (or, "RED", a redemption); "" when NSE gives none. */
const approvalLink = async (ref, post = nsePost, productType = "CL_ACT") => {
  const link = await authLink({ productType, productRefId: ref, post }).catch(() => "");
  return /^https:\/\//i.test(link) ? link : "";
};

/**
 * Is this PAN KYC-validated (NSE KYC_CHECK, read-only)? { status: "valid" | "invalid" | "unknown",
 * message, remark }. Seen live 2027-01-01: S "KYC Validated", F "NOT AVAILABLE" (no such KYC), and
 * F "SERVICE NOT REACHABLE", which says nothing about the PAN. Seen live 2027-01-02: the first
 * request after a quiet spell hangs and the next answers in 2 s, hence `tries` (8 s each).
 */
async function panKyc(u, { post = nsePost, tries = 1 } = {}) {
  const pan = s(u.pan).toUpperCase();
  const unknown = { status: "unknown", message: "We could not check your PAN's KYC right now. Please try again in a few minutes.", remark: "" };
  if (!pan) return unknown;
  let reply;
  try {
    reply = await post("utility/KYC_CHECK", { pan_no: pan }, { timeout: 8000 });
  } catch (e) {
    console.error("[nse] PAN KYC not checked:", e.message);
    return tries > 1 ? panKyc(u, { post, tries: tries - 1 }) : unknown;
  }
  const status = s(reply?.kyc_status).toUpperCase();
  const remark = s(reply?.kyc_status_remark);
  if (status === "S") return { status: "valid", message: "", remark };
  if (!status || /reachable|time.?out|error|try again/i.test(remark)) return unknown;
  return { status: "invalid", message: `Your PAN's KYC is not valid yet${remark ? ` (${remark.toLowerCase()})` : ""}. Open your personal details and continue to proceed to EKYC.`, remark };
}

// The only fund houses NSE's e-KYC goes through, with its RTA codes (NSE MF Invest API FAQ, "KYC
// Fresh Register API"). The "AXF" in the API document's sample is not one of them.
const EKYC_AMCS = {
  B: "Aditya Birla Sun Life Mutual Fund", G: "Bandhan Mutual Fund", CR: "Canara Robeco Mutual Fund", H: "HDFC Mutual Fund",
  O: "HSBC Mutual Fund", K: "Kotak Mahindra Mutual Fund", UK: "Union Mutual Fund",
};
// Each request emails the investor, so a repeat within 10 minutes gets the same link.
// ponytail: in memory, a restart asks NSE again.
const ekycLinks = {};

/** NSE's "Proceed to EKYC": register this PAN for a fresh KYC and return the link where the investor does it. */
async function registerEkyc(u, amc, { post = nsePost } = {}) {
  const key = `${u.pan} ${amc}`;
  if (ekycLinks[key]?.until > Date.now()) return ekycLinks[key].link;
  const reply = await post("EKYC/EKYCREG", { amcCode: amc, panNo: s(u.pan).toUpperCase(), mobileNo: normalizeMobile(u.mobile), invEmail: s(u.email) }, { timeout: 15000, version: "v1" });
  const link = s(reply?.link);
  if (!/^https:\/\//i.test(link)) throw new NseError(s(reply?.message) || "NSE gave no EKYC link", { body: reply });
  ekycLinks[key] = { link, until: Date.now() + 600000 };
  return link;
}

/** A code is this investor's account only when NSE has it under their PAN. */
const samePan = (client, pan) => Boolean(client?.pan) && client.pan === s(pan).toUpperCase();

/**
 * Open this investor on NSE, once: look the code up, register it when NSE has no such code, then
 * FATCA and eLOG together, then the approval link. The browser picks the code, so it may be someone
 * else's: registering over an account, or uploading to one, happens only under this investor's PAN.
 * `existing` = the investor already has this code; without it, an unanswered question stops before
 * any call. An account still pending gets FATCA and eLOG again, as they may be what failed last
 * time. `until` = when the caller has to answer: no step starts that could run past it. Never
 * throws, because a failure here must not undo the BSE account; "unknown" = NSE did not say, ask later.
 */
async function openAccount(u, { existing = false, post = nsePost, until = Infinity } = {}) {
  const code = s(u.client_code);
  const result = (status, message = "", approval_link = "") => ({ status, message: neutral(message), approval_link });
  const taken = () => result("failed", "This client code belongs to another account. Please contact support.");
  const left = () => until - Date.now();
  const problem = accountProblem(u);
  if (problem && !existing) return result("failed", problem);
  let now;
  try {
    now = await clientStatus(code, { post });
  } catch (e) {
    console.error("[nse] account not looked up:", e.message);
    return problem ? result("failed", problem) : result("unknown", e.message);
  }
  if (now.status === "missing") {
    if (problem) return result("failed", problem);
    // 8 s for the PAN check, 20 s to register, 8 s to look again if that reply is lost.
    if (left() < 36000) return result("failed", "The exchange was too slow, so your account was not opened. Please submit again.");
    const kyc = await panKyc(u, { post });
    if (kyc.status !== "valid") return result("failed", kyc.message);
    try {
      await registerUcc(u, { post });
      now = { status: "pending", message: "", pan: s(u.pan).toUpperCase() };
    } catch (e) {
      console.error("[nse] account not opened:", e.message);
      // The registration may have landed even though its reply was lost.
      now = await clientStatus(code, { post }).catch(() => null);
      if (!now || now.status === "missing") return result(lostReply(e) ? "unknown" : "failed", e.message);
    }
  }
  if (!samePan(now, u.pan)) return s(u.pan) ? taken() : result("failed", problem);
  if (now.status === "active") return result("active");
  if (problem) return result("failed", problem);

  const upload = async ([label, send]) => {
    if (left() < 10000) return `${label}: not sent in time, please submit again`;
    return send(u, { post }).then(() => "", (e) => {
      console.error(`[nse] ${label} not uploaded:`, e.message);
      return `${label}: ${e.message}`;
    });
  };
  const open = (await Promise.all([["tax declaration (FATCA)", uploadFatca], ["declaration log (eLOG)", uploadElog]].map(upload))).filter(Boolean);
  // now.message was read before the uploads, so a FATCA/eLOG remark in it is out of date.
  const message = open.length ? `Your account is registered, but this is still outstanding: ${open.join("; ")}` : /fatca|elog/i.test(now.message) ? "" : now.message;
  return result("pending", message, left() < 10000 ? "" : await approvalLink(code, post));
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

/**
 * BSE refused only because this UCC cannot trade there (`ucc: id_not_exist`: not registered, or
 * not activated). Nothing was placed, so the account the investor has on NSE may take the order.
 */
const uccNotOnBse = (reply) => {
  const m = Array.isArray(reply?.messages) ? reply.messages : [];
  return /^(error|failure|failed)$/i.test(s(reply?.status)) && m.length > 0 && m.every((x) => s(x?.errcode) === "id_not_exist" && s(x?.field).split(".").pop() === "ucc");
};

module.exports = {
  GENDER,
  occupationOf,
  stateCode,
  addressLines,
  nomination,
  isoToDmy,
  rowResult,
  lostReply,
  neutral,
  orderProblem,
  samePan,
  uccNotOnBse,
  uccInput,
  clientStatus,
  panKyc,
  EKYC_AMCS,
  registerEkyc,
  approvalLink,
  openAccount,
  nseMaster,
  nseNfos,
  openNfo,
  parseMaster,
  pickScheme,
  orderPayload,
  placeOrder,
  placeFirst,
  cancelOrder,
  paymentLink,
  xsipPayload,
  registerXsip,
  cancelXsip,
  pauseXsip,
  registerMandate,
  authLink,
  mandateStatus,
  uccPayload,
  fatcaPayload,
  elogPayload,
  registerUcc,
  bseUnavailable,
  bseNeverConnected,
  UCC_KEYS,
  FATCA_KEYS,
  _reset: () => (cache = { at: 0, rows: null, inflight: null }),
};
