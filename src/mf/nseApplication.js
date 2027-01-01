// The full NSE account application (nseApplicationForm.js), sent to NSE one step at a time.
//
// Laravel keeps the application, its files and every result; it calls this server with the shared
// service secret, one step per request, and stores what comes back. So a browser can never write
// a result, a lost connection repeats one step instead of the whole registration, and nothing here
// has to remember anything.
//
// Endpoints and keys: NSEMF_API_Details v1.9.8. NSE has no test server that accepts our login, so
// nothing below that WRITES has been run against NSE.
const { isIP } = require("net");
const { nsePost, NseError } = require("./nse");
const { UCC_KEYS, FATCA_KEYS, EKYC_AMCS, GENDER, occupationOf, stateCode, addressLines, nomination, uccInput, panKyc, isoToDmy, rowResult, lostReply, clientStatus, samePan, neutral } = require("./nseOrders");
const { fields, FATCA_OCC_TYPE, facts, cleanForm, formErrors, people, documentsFor, fatcaTax } = require("./nseApplicationForm");

const { COUNTRY } = require("./nseMasters");

const s = (v) => (v == null ? "" : String(v).trim());
const typeOf = Object.fromEntries(fields.map((f) => [f.key, f.type]));
const sent = (key, v) => (typeOf[key] === "date" ? isoToDmy(v) : s(v));
const blank = (keys) => Object.fromEntries(keys.map((k) => [k, ""]));

/**
 * A first form from what the investor already gave us. Only their own answers and the two choices
 * of an ordinary investor (one resident person, not exempt from PAN), all open to change.
 */
function seedForm(investor) {
  const u = uccInput(investor, "");
  const attempt = (f) => { try { return s(f()); } catch { return ""; } };
  const [address_1, address_2] = addressLines({ ...u.address, line2: investor?.profile?.address_line2 });
  const pan = s(u.pan).toUpperCase();
  const nominees = nomination(u);
  const form = {
    tax_status: "01", holding_nature: "SI", primary_holder_pan_exempt: "N",
    primary_holder_first_name: u.first_name, primary_holder_middle_name: u.middle_name, primary_holder_last_name: u.last_name,
    gender: GENDER[s(u.gender).toUpperCase()], primary_holder_dob_incorporation: s(u.dob).slice(0, 10), occupation_code: occupationOf(u.occupation)[0], primary_holder_pan: pan,
    email: u.email, indian_mobile_no: s(u.mobile).replace(/\D/g, "").slice(-10),
    address_1, address_2, address_3: u.address.line3, city: u.address.city, state: attempt(() => stateCode(u.address.state)), pincode: u.address.pincode,
    cheque_name: u.cheque_name, div_pay_mode: u.div_pay_mode,
    primary_fatca_po_bir_inc: u.fatca.birth_place, primary_fatca_co_bir_inc: u.fatca.birth_country, primary_fatca_srce_wealt: u.fatca.wealth_source,
    primary_fatca_inc_slab: u.fatca.income_slab, primary_fatca_pep_flag: u.fatca.pep, primary_fatca_occ_code: occupationOf(u.occupation)[1],
    // Only when the nominees on file are complete; "no nominee" is never assumed.
    ...(u.nominees.length && !nominees.bad.length ? { ...nominees.fields, nominee_count: String(u.nominees.length) } : {}),
  };
  const banks = u.banks.filter((b) => s(b.acc_no));
  if (banks.length) Object.assign(form, { bank_count: String(banks.length), default_bank: "1" });
  banks.forEach((b, i) => Object.assign(form, { [`account_type_${i + 1}`]: b.acc_type, [`account_no_${i + 1}`]: b.acc_no, [`ifsc_code_${i + 1}`]: b.ifsc, [`micr_no_${i + 1}`]: b.micr }));
  // nomination() writes NSE's dates; the form keeps ISO ones.
  for (const k of Object.keys(form)) if (typeOf[k] === "date") form[k] = s(form[k]).replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, "$3-$2-$1");
  const clean = cleanForm(form);
  // A stored answer the form would refuse is left for the investor to give again.
  const errors = formErrors(clean);
  return Object.fromEntries(Object.entries(clean).filter(([k]) => !errors[k]));
}

// ── Payloads ──────────────────────────────────────────────────────────────────────────────
/** registration/CLIENTCOMMON183: all 175 request keys, blank when the investor was not asked. */
function uccRow(form, code) {
  const row = blank(UCC_KEYS);
  for (const k of UCC_KEYS) if (form[k]) row[k] = sent(k, form[k]);
  for (let i = 1; i <= Number(form.bank_count); i++) row[`default_bank_flag_${i}`] = Number(form.default_bank) === i ? "Y" : "N";
  // NSE, live 2027-01-02: "COUNTRY MUST BE 'INDIA'". The name, as in its sample, not the master's code.
  row.country = COUNTRY[row.country] || "";
  row.client_code = code;
  return row;
}

// FATCA_COMMON has the FATCA keys without the flat ubo_ ones (they move to ubo_details), plus these.
const COMMON_KEYS = [...FATCA_KEYS.filter((k) => !/^(ubo_(?!appl|count|df)|filler)/.test(k)), "ubo_exch", "ubo_isin", "ubo_rel_li", "npo_form", "npo_dcl", "npo_rgno"];
const UBO_KEYS = "ubo_name ubo_pan ubo_nation ubo_add1 ubo_add2 ubo_add3 ubo_city ubo_pin ubo_state ubo_cntry ubo_add_ty ubo_ctr ubo_tin ubo_id_ty ubo_cob ubo_dob ubo_gender ubo_fr_nam ubo_occ ubo_occ_ty ubo_tel ubo_mobile ubo_code ubo_hol_pc ubo_categ ubo_pep_fl ubo_email ubo_smo_de".split(" ");
const isGroup = (form) => ["huf", "entity"].includes(facts(form).kind);

/** One holder's FATCA row: { path, row }. HUF and non-individuals go to FATCA_COMMON, which has the UBO list. */
function fatcaRow(form, holder) {
  const group = holder === "primary" && isGroup(form);
  const person = people(form).find((p) => p.id === holder);
  if (!person) throw new NseError(`There is no ${holder} holder on this application.`, { notSent: true });
  const row = blank(group ? COMMON_KEYS : FATCA_KEYS);
  const pre = `${holder}_fatca_`;
  for (const k of Object.keys(row)) if (form[pre + k]) row[k] = sent(pre + k, form[pre + k]);
  Object.assign(row, {
    pan_rp: person.pan,
    pekrn: person.pekrn,
    inv_name: person.name.slice(0, 70),
    dob: isoToDmy(person.dob),
    tax_status: fatcaTax(holder === "primary" ? form.tax_status : row.tax_status),
    data_src: form.paperless_flag === "P" ? "P" : "E",
    occ_type: FATCA_OCC_TYPE[row.occ_code] || "",
    exch_name: "O", // "Only allow O"
    ubo_appl: "N",
    sdf_flag: "Y",
    ubo_df: "N",
    log_name: form.paperless_flag === "P" ? "" : person.name.slice(0, 30),
  });
  if (!group) return { path: "registration/FATCA", row };

  const entity = facts(form).kind === "entity";
  for (const k of ["corp_servs", "net_worth", "nw_date", "exemp_code", "ffi_drnfe", "giin_no", "spr_entity", "giin_na", "giin_exemc", "nffe_catg", "act_nfe_sc", "nature_bus", "rel_listed", "ubo_appl", "ubo_count", "ubo_exch", "ubo_isin", "ubo_rel_li", "npo_form", "npo_dcl", "npo_rgno"]) row[k] = sent(k, form[k]);
  // "Default Y for entities"; an HUF needs it only to send its owners (API p.83).
  row.ubo_df = entity || form.ubo_appl === "Y" ? "Y" : "N";
  row.ubo_details = Array.from({ length: form.ubo_appl === "Y" ? Number(form.ubo_count) : 0 }, (_, i) => {
    const ubo = Object.fromEntries(UBO_KEYS.map((k) => [k, sent(`ubo_${i + 1}_${k}`, form[`ubo_${i + 1}_${k}`])]));
    return { ...ubo, ubo_occ_ty: FATCA_OCC_TYPE[ubo.ubo_occ] || "" };
  });
  return { path: "registration/FATCA_COMMON", row };
}

/** registration/eLOG: where and when each holder agreed, as Laravel recorded it. Never made up. */
function elogRow(form, code, consents) {
  const body = { client_code: code };
  const holders = people(form);
  for (const id of ["primary", "second", "third"]) {
    const person = holders.find((p) => p.id === id);
    const given = consents?.[id];
    const at = s(given?.at);
    const ms = /(Z|[+-]\d{2}:?\d{2})$/i.test(at) ? Date.parse(at) : NaN;
    if (person && (!isIP(s(given?.ip)) || Number.isNaN(ms) || ms > Date.now() + 60000)) throw new NseError(`${person.name} has not agreed yet.`, { notSent: true });
    const [y, m, d, time] = person ? new Date(ms + 5.5 * 3600000).toISOString().slice(0, 19).split(/[-T]/) : [];
    Object.assign(body, {
      [`${id}_holder_pan`]: person?.pan || "",
      [`${id}_holder_ip_address`]: person ? s(given.ip) : "",
      [`${id}_holder_log_date`]: person ? `${d}-${"JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ")[m - 1]}-${y.slice(2)} ${time}` : "",
    });
  }
  return body;
}

/** fileupload/* bodies. `file` = { name, data (base64) }. */
function uploadBody(type, form, code, file) {
  if (!file?.data) throw new NseError("The file is missing. Please upload it again.", { notSent: true });
  const ext = (/\.(jpe?g|png|tiff?|pdf)$/i.exec(s(file.name)) || [])[0];
  if (!ext) throw new NseError("Upload a JPG, PNG, TIF or PDF file.", { notSent: true });
  // Our own name: 40 characters at most, and the investor's file name can hold anything.
  const file_name = `${code}_${type}${ext.toLowerCase()}`.slice(-40);
  const file_data = file.data;
  if (type === "aof") return ["fileupload/AOFIMG", { client_code: code, file_name, document_type: "NRM", file_data }]; // NRM = regular plans: we are a distributor, not an RIA
  if (type === "fatca_image") return ["fileupload/FATCAIMG", { file_name, pan_no: s(form.primary_holder_pan), file_data }];
  if (type === "poa") return ["fileupload/POA_UPLOAD", { client_code: code, file_name, file_data }];
  const i = Number(/^cheque_([1-5])$/.exec(type)?.[1]);
  if (!i || i > Number(form.bank_count)) throw new NseError("This document does not belong to this application.", { notSent: true });
  return ["fileupload/CANCELCHEQUE", { file_name, client_code: code, account_no: form[`account_no_${i}`], ifsc: form[`ifsc_code_${i}`], account_type: form[`account_type_${i}`], file_data }];
}

// ── Steps ─────────────────────────────────────────────────────────────────────────────────
/**
 * Every step this application needs, in order. FATCA and files name a client NSE must already have.
 * No "elog": NSE takes it only from a "trusted" member and refused ours (2027-01-02). The holders approve
 * on NSE's own link instead, and the account completes only when NSE's reports show that.
 * ponytail: runStep still knows "elog"; if NSE makes us a trusted member, list it here again for paperless forms.
 */
function stepsFor(form, uploaded = []) {
  const files = documentsFor(form).filter((d) => d.required || uploaded.includes(d.type)).map((d) => `file_${d.type}`);
  return ["ucc", ...people(form).map((p) => `fatca_${p.id}`), ...files, "link"];
}

const done = (ref = "", remark = "", more = {}) => ({ status: "done", ref: s(ref), remark: s(remark), ...more });
const hundred = (reply, statusKey, messageKey) => {
  if (s(reply?.[statusKey]) === "100") return done("", reply[messageKey]);
  // No status at all: nobody knows what NSE did.
  throw new NseError(s(reply?.[messageKey]) || "The exchange did not accept this.", s(reply?.[statusKey]) ? { body: reply } : {});
};

/** NSE's links where each holder approves the account (GET_LINK, CL_ACT). */
async function approvalLinks(code, post) {
  const reply = await post("reports/GET_LINK", { productType: "CL_ACT", productRefId: code }, { timeout: 15000 });
  const links = Object.fromEntries([["primary", "first"], ["second", "second"], ["third", "third"]].map(([id, n]) => [id, s(reply?.[`${n}HolderLink`])]).filter(([, l]) => /^https:\/\//i.test(l)));
  if (s(reply?.errorMessage) || !links.primary) throw new NseError(s(reply?.errorMessage) || "The exchange gave no approval link.", { body: reply });
  return links;
}

/** Our client code at NSE: "ours", "taken" or "missing". Throws when NSE did not say. */
async function ownership(form, code, attempted, post) {
  const found = await clientStatus(code, { post });
  if (found.status === "missing") return "missing";
  const pan = s(form.primary_holder_pan);
  // A PAN exempt investor has none to compare. The code is made by our server, so it is theirs
  // once this application has sent it.
  return pan ? (samePan(found, pan) ? "ours" : "taken") : attempted && !found.pan ? "ours" : "taken";
}

/** Registers the client once: a code NSE already has under this PAN is never sent again. */
async function registerClient(form, code, attempted, post) {
  const taken = () => { throw new NseError("This client code belongs to another account. Please contact support.", { notSent: true }); };
  const before = await ownership(form, code, attempted, post);
  if (before === "ours") return done("", "Already registered");
  if (before === "taken") taken();
  try {
    const row = rowResult(await post("registration/CLIENTCOMMON183", { reg_details: [uccRow(form, code)] }, { timeout: 25000 }), "reg_details", "reg_status", "reg_remark");
    return done(row.reg_id, row.reg_remark);
  } catch (e) {
    if (!lostReply(e)) throw e;
    // The registration may have landed although its reply was lost.
    if ((await ownership(form, code, true, post).catch(() => "")) === "ours") return done("", "Registered; the reply was lost");
    throw e;
  }
}

/**
 * Run one step. { status: "done" | "failed" | "unknown", ref, remark, links? }. Never throws.
 * "unknown": NSE may have taken it; running the step again is safe (see registerClient; the rest
 * replace what was sent before). `attempted`: this application has sent its client code before.
 */
async function runStep(step, { form: raw, code, consents, file, attempted = false }, { post = nsePost } = {}) {
  try {
    const form = cleanForm(raw);
    if (!/^[A-Z0-9]{1,10}$/.test(s(code))) throw new NseError("The application has no client code.", { notSent: true });
    if (step === "ucc") {
      const bad = Object.values(formErrors(form));
      if (bad.length) throw new NseError(`Please correct: ${bad.slice(0, 5).join("; ")}`, { notSent: true });
      return await registerClient(form, code, attempted, post);
    }
    if (step.startsWith("fatca_")) {
      const { path, row } = fatcaRow(form, step.slice(6));
      const result = rowResult(await post(path, { reg_details: [row] }, { timeout: 15000 }), "reg_details", "reg_status", "reg_remark");
      return done(result.reg_id, result.reg_remark);
    }
    if (step === "elog") return hundred(await post("registration/eLOG", elogRow(form, code, consents), { timeout: 15000 }), "elog_status", "elog_status_message");
    if (step.startsWith("file_")) {
      const [path, body] = uploadBody(step.slice(5), form, code, file);
      return hundred(await post(path, body, { timeout: 40000 }), "status", "message");
    }
    if (step === "link") return done("", "", { links: await approvalLinks(code, post) });
    throw new NseError("Unknown step.", { notSent: true });
  } catch (e) {
    console.error(`[nse] application step ${step}:`, maskPan(e.message));
    return { status: lostReply(e) ? "unknown" : "failed", ref: "", remark: maskPan(neutral(e.message)) };
  }
}

/** PANs never go into a log or a stored remark. */
const maskPan = (t) => s(t).replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, (p) => `${p.slice(0, 2)}XXXXXX${p.slice(-2)}`);

// ── What NSE says now ─────────────────────────────────────────────────────────────────────
const YES = /^(s|y|yes|success|successful|verified|validated|kyc (validated|verified|registered)|registered|authori[sz]ed?)$/i;
const NO = /^(f|n|no|fail|failed|failure|rejected|invalid|not (available|verified|registered))$/i;
const said = (v) => (!s(v) || s(v) === "-" ? "pending" : YES.test(s(v)) ? "done" : NO.test(s(v)) ? "failed" : "pending");
const exists = (v) => /^y/i.test(s(v));
const rowsOf = (reply) => (Array.isArray(reply?.report_data) ? reply.report_data : []);

/**
 * NSE's KYC status of each holder (CLIENT_KYC_REPORT by PAN). A PAN without a row there gets NSE's
 * PAN check, the one the form's personal step runs: valid is "done", anything else stays "unknown". `remark` is NSE's own wording.
 */
async function kycReport(form, { post = nsePost } = {}) {
  const holders = people(cleanForm(form));
  const pans = holders.map((h) => h.pan).filter(Boolean);
  const reply = pans.length ? await post("reports/CLIENT_KYC_REPORT", { pan_no: pans.join(",") }, { timeout: 15000 }).catch((e) => {
    if (e.body && /no (record|data)|not (found|exist)/i.test(e.message)) return {};
    throw e;
  }) : {};
  return Object.fromEntries(await Promise.all(holders.map(async (h) => {
    const row = h.pan && rowsOf(reply).find((r) => s(r.client_pan).toUpperCase() === h.pan);
    if (row) return [h.id, { status: said(row.kyc_status), remark: maskPan(s(row.status_remark)) }];
    const check = h.pan ? await panKyc(h, { post, tries: 3 }) : {};
    return [h.id, { status: check.status === "valid" ? "done" : "unknown", remark: maskPan(s(check.remark)) }];
  })));
}

const day = (ms) => new Date(ms + 5.5 * 3600000).toISOString().slice(0, 10).split("-").reverse().join("-");

/**
 * Everything NSE holds on this client, read from its reports. Null when NSE does not have the client;
 * throws when the main report did not answer. A side report that fails is listed in `unread`.
 */
async function reconcile({ form: raw, code, since }, { post = nsePost, now = Date.now() } = {}) {
  const form = cleanForm(raw);
  const WEEK = 7 * 86400000;
  const week = (end) => ({ from_date: day(end - 6 * 86400000), to_date: day(end), client_code: code });
  const ask = (report, body) => post(`reports/${report}`, body, { timeout: 15000 });
  // NSE answers for 7 days at a time (API p.122), and a holder may approve weeks after registration.
  // ponytail: looks back 12 weeks at most; an account untouched for longer needs a person anyway.
  const oldest = Math.max(Date.parse(since) || now, now - 11 * WEEK);
  let end = now;
  let row;
  for (; !row && (end === now || end + WEEK / 7 > oldest); end -= WEEK) {
    const main = await ask("CLIENT_DETAIL_REPORT", week(end)).catch((e) => {
      if (e.body && /no (record|data)|not (found|exist)/i.test(e.message)) return { response_status: "S" };
      throw e;
    });
    row = rowsOf(main).find((r) => s(r.client_code) === code);
    if (!row && !/^s/i.test(s(main?.response_status))) throw new NseError("The exchange returned no client report.", { body: main });
  }
  if (!row) return null;
  const range = week(end + WEEK);
  const holders = people(form);
  const pan = s(form.primary_holder_pan);
  if (pan && !samePan({ pan: s(row.primary_holder_pan).toUpperCase() }, pan)) throw new NseError("This client code belongs to another account. Please contact support.", { notSent: true });

  const unread = [];
  const side = (name, body) => ask(name, body).then(rowsOf, (e) => {
    console.warn(`[nse] ${name} not read:`, maskPan(e.message));
    unread.push(name);
    return [];
  });
  const fatcaIds = holders.map((h) => h.pan || h.pekrn).filter(Boolean).join(",");
  const [auth, kyc, fatca, aof, elog, master] = await Promise.all([
    side("CLIENT_AUTHORIZATION", range),
    side("CLIENT_KYC_REPORT", { client_code: code }),
    fatcaIds ? side("FATCA_REPORT", { pan_pkern_no: fatcaIds }) : [],
    side("AOF_IMAGE_UPLOAD_REPORT", { client_code: code }),
    side("ELOG_UPLOAD_REPORT", { client_code: code }),
    side("client_master_report", { client_code: code }),
  ]);
  const authRow = auth.find((r) => s(r.client_code) === code) || {};
  const masterRow = master.find((r) => s(r.client_code) === code) || {};
  const rta = (r) => r && { cams: s(r.camsresponsestatus ?? r.cams_status), cams_remark: s(r.camsremarks ?? r.cams_reason), kfin: s(r.kfinresponsestatus ?? r.kfin_status), kfin_remark: s(r.kfinremarks ?? r.kfin_reason) };
  const ORDINAL = { primary: "first", second: "second", third: "third" };
  const pick = (key) => s(row[key]) && s(row[key]) !== "-" ? row[key] : authRow[key];

  const people_ = Object.fromEntries(holders.map((h) => {
    const n = ORDINAL[h.id];
    const k = kyc.find((r) => h.pan && s(r.client_pan).toUpperCase() === h.pan);
    const pre = h.pre === "guardian" ? "primary_holder" : h.pre;
    const fatcaReport = fatca.find((r) => (h.pan && s(r.pan_rp).toUpperCase() === h.pan) || (h.pekrn && s(r.pekrn).toUpperCase() === h.pekrn));
    const mine = (r) => h.pan && s(r.pan).toUpperCase() === h.pan;
    return [h.id, {
      kyc: said(k?.kyc_status ?? pick(`${pre}_kyc_status`)),
      kyc_remark: maskPan(s(k?.status_remark ?? pick(`${pre}_kyc_status_remarks`))),
      fatca: exists(pick(`${n}_holder_fatca_exists`)) || Boolean(fatcaReport),
      fatca_rta: rta(fatcaReport) || null,
      aof: exists(row[`${n}_holder_normal_aof_exists`]) || exists(authRow[`${n}_holder_aof_exists`]) || aof.some(mine),
      aof_rta: rta(aof.find(mine)) || null,
      elog: exists(row[`${n}_holder_eLog_exists`]) || exists(authRow[`${n}_holder_elog_exists`]) || elog.some(mine),
      elog_rta: rta(elog.find(mine)) || null,
      auth: said(pick(`${n}_holder_auth_status`)),
      auth_remark: maskPan(s(pick(`${n}_holder_auth_remarks`))),
    }];
  }));
  return {
    active: s(row.ucc_status).toUpperCase() === "ACTIVE",
    ucc_status: s(row.ucc_status),
    remediation: maskPan(neutral(s(row.ucc_remediation).replace(/^-$/, ""))),
    demat: form.client_type === "D" ? { status: s(pick("demat_status")), remark: s(pick("dp_remarks")) } : null,
    banks: [1, 2, 3, 4, 5].filter((i) => s(row[`bank${i}_account_no`])).map((i) => ({
      account: `XXXX${s(row[`bank${i}_account_no`]).slice(-4)}`, ifsc: s(row[`bank${i}_ifsc`]), name: s(row[`bank${i}_name`]),
      status: s(row[`bank${i}_status`]), remark: s(row[`bank${i}_rejection_remarks`]),
    })),
    nomination: s(masterRow.nomination_opt),
    holders: people_,
    unread,
  };
}

// ── After registration ────────────────────────────────────────────────────────────────────
/** RESEND_COMM: NSE emails and texts the holders their approval link again. */
async function resend(code, { post = nsePost } = {}) {
  const reply = await post("registration/RESEND_COMM", { productType: "CL_ACT", productRefId: code }, { timeout: 15000 });
  if (!/^s/i.test(s(reply?.response_status))) throw new NseError(s(reply?.error_remark) || "The exchange did not resend the message.", { body: reply });
}

/** Fresh KYC for one holder, on their request: NSE emails them and returns the link where they do it. */
async function freshKyc(raw, holder, amc, { post = nsePost } = {}) {
  const form = cleanForm(raw);
  const person = people(form).find((p) => p.id === holder);
  const mobile = s(holder === "primary" ? form.indian_mobile_no : form[`${holder}_holder_mobile`]);
  if (!Object.hasOwn(EKYC_AMCS, s(amc))) throw new NseError("Select an AMC.", { notSent: true });
  if (!person?.pan || !mobile || !person.email) throw new NseError("This holder's PAN, mobile and email are needed for EKYC.", { notSent: true });
  const reply = await post("EKYC/EKYCREG", { amcCode: amc, panNo: person.pan, mobileNo: mobile, invEmail: person.email }, { timeout: 15000, version: "v1" });
  if (!/^https:\/\//i.test(s(reply?.link))) throw new NseError(s(reply?.message) || "The exchange gave no EKYC link.", { body: reply });
  return s(reply.link);
}

/** CLIENTBANKDTL: add or remove a bank on a registered client. */
async function changeBank(code, action, bank, { post = nsePost } = {}) {
  const row = {
    client_code: code, action_type: action, account_type: s(bank?.account_type), account_no: s(bank?.account_no), micr_no: s(bank?.micr_no),
    ifsc_code: s(bank?.ifsc_code).toUpperCase(), default_bank_flag: bank?.default_bank_flag === "Y" ? "Y" : "N",
  };
  if (!["ADD", "DEL"].includes(action) || !["SB", "CB", "NE", "NO"].includes(row.account_type) || !/^\d{1,40}$/.test(row.account_no) || !/^(\d{9})?$/.test(row.micr_no) || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(row.ifsc_code)) {
    throw new NseError("Check the account type, number, IFSC and MICR.", { notSent: true });
  }
  const result = rowResult(await post("registration/CLIENTBANKDTL", { bank_dtl: [row] }, { timeout: 20000 }), "bank_dtl", "status", "error_remark");
  return s(result.error_remark);
}

/**
 * Sends the whole form again for a client NSE still calls inactive: it takes no CLIENTBANKDTL then and
 * says "KINDLY USE UCC MODIFICATION" (live, 2027-01-02). An active account is never sent again.
 * NSE's document names no separate call for a modification, so this one is not proven until NSE accepts it.
 */
async function modifyClient(raw, code, { post = nsePost } = {}) {
  const form = cleanForm(raw);
  const bad = Object.values(formErrors(form));
  if (bad.length) throw new NseError(`Please correct: ${bad.slice(0, 5).join("; ")}`, { notSent: true });
  const found = await clientStatus(code, { post });
  if (found.status !== "pending" || !samePan(found, s(form.primary_holder_pan))) throw new NseError("This account cannot be corrected here. Please check its status.", { notSent: true });
  return s(rowResult(await post("registration/CLIENTCOMMON183", { reg_details: [uccRow(form, code)] }, { timeout: 25000 }), "reg_details", "reg_status", "reg_remark").reg_remark);
}

module.exports = { modifyClient, seedForm, uccRow, fatcaRow, elogRow, uploadBody, stepsFor, runStep, kycReport, reconcile, resend, freshKyc, changeBank, maskPan, COMMON_KEYS, UBO_KEYS };
