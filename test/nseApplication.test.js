// The full NSE account application, against a stand-in for NSE. Nothing here reaches NSE.
const test = require("node:test");
const assert = require("node:assert/strict");
const { NseError, nsePost } = require("../src/mf/nse");
const { UCC_KEYS } = require("../src/mf/nseOrders");
const F = require("../src/mf/nseApplicationForm");
const A = require("../src/mf/nseApplication");
const { make, nominee, PANS } = require("./fixtures/nseForms");

const CODE = "WC00000001";
const ok = (form) => assert.deepEqual(F.formErrors(form), {});
const bad = (form, key, re) => assert.match(F.formErrors(form)[key] || "", re, JSON.stringify(F.formErrors(form)));
const AT = "2026-12-31T20:10:05+00:00";
const CONSENT = { ip: "49.36.10.20", at: AT };
const huf = (more) => make({ tax_status: "03", primary_holder_pan: "ABCHE1234F", ubo_appl: "N", npo_form: "N", ...more });
const company = (more) => make({ tax_status: "04", primary_holder_pan: "ABCCE1234F", ...more });
const minor = (more) => make({ tax_status: "02", primary_holder_dob_incorporation: "2020-01-01", ...more });

/** NSE as its document describes it. `says` overrides one reply by API name. */
function fakeNse(says = {}) {
  const calls = [];
  let client = null;
  const post = async (path, body) => {
    const name = path.split("/").pop();
    calls.push([name, body, path]);
    if (says[name]) return says[name](body, calls.filter(([n]) => n === name).length, (row) => (client = row));
    const rep = (report_data) => ({ response_status: "S", report_data });
    if (name === "CLIENT_DETAIL_REPORT") return client ? rep([client]) : rep(null);
    if (name === "CLIENTCOMMON183") {
      client = { ...body.reg_details[0], ucc_status: "INACTIVE" };
      return { reg_details: [{ ...body.reg_details[0], reg_id: "77", reg_status: "REG_SUCCESS", reg_remark: "" }] };
    }
    if (name === "FATCA" || name === "FATCA_COMMON") return { reg_details: [{ reg_id: "88", reg_status: "REG_SUCCESS", reg_remark: "" }] };
    if (name === "eLOG") return { elog_status: "100", elog_status_message: "eLog Uploaded Successfully!!" };
    if (path.startsWith("fileupload/")) return { status: "100", message: "Uploaded" };
    if (name === "GET_LINK") return { firstHolderLink: "https://nse.example/a", secondHolderLink: "https://nse.example/b", thirdHolderLink: "", errorMessage: "" };
    return rep([]);
  };
  return { post, calls, names: () => calls.map(([n]) => n) };
}
const timeout = () => { throw new NseError("NSE unreachable: timeout of 25000ms exceeded"); };
const step = (name, form, nse, more = {}) => A.runStep(name, { form, code: CODE, ...more }, { post: nse.post });

// ── The form ──────────────────────────────────────────────────────────────────────────────
test("every tax status NSE lists can be filled in; only Local Authority has no FATCA code", () => {
  const PAN = { huf: "ABCHE1234F", entity: "ABCCE1234F" };
  const stuck = F.LISTS.tax_status.filter(({ value }) => {
    const kind = F.kindOf(value);
    return Object.keys(F.formErrors(make({ tax_status: value, ...(PAN[kind] && { primary_holder_pan: PAN[kind] }), ...(kind === "minor" && { primary_holder_dob_incorporation: "2020-01-01" }) }))).length;
  });
  assert.deepEqual(stuck.map((t) => t.value), ["79"]);
});

test("questions follow the investor: resident, NRI, minor, HUF, company", () => {
  const asked = (form) => F.fields.filter((f) => F.isShown(f, F.facts(form))).map((f) => f.key);
  const resident = asked(make());
  for (const k of ["guardian_first_name", "foreign_address_1", "second_holder_pan", "ubo_count", "net_worth", "cdsl_dpid", "nominee_1_name"]) assert.ok(!resident.includes(k), k);
  assert.ok(asked(make({ tax_status: "21" })).includes("foreign_address_1"));
  bad({ ...make({ tax_status: "21" }), foreign_address_country: "" }, "foreign_address_country", /required/);
  assert.ok(asked(minor()).includes("guardian_pan"));
  assert.ok(!asked(huf()).includes("gender"));
  assert.ok(asked(company()).includes("net_worth"));
});

test("minor, joint and anyone-or-survivor holders", () => {
  ok(minor());
  bad({ ...minor(), primary_holder_dob_incorporation: "1985-04-11" }, "primary_holder_dob_incorporation", /under 18/);
  bad({ ...make(), primary_holder_dob_incorporation: "2020-01-01" }, "primary_holder_dob_incorporation", /guardian/);
  bad({ ...minor(), guardian_dob: "2020-01-01" }, "guardian_dob", /18 or older/);
  for (const holding_nature of ["JO", "AS"]) {
    ok(make({ holding_nature, has_third_holder: "N" }));
    ok(make({ holding_nature, has_third_holder: "Y" }));
    bad({ ...make({ holding_nature, has_third_holder: "N" }), second_holder_email: "" }, "second_holder_email", /required/);
  }
  bad({ ...make({ holding_nature: "JO", has_third_holder: "N" }), second_holder_pan: PANS.primary_holder_pan }, "second_holder_pan", /same PAN/);
});

test("PAN exempt: the category and KRA reference replace the PAN", () => {
  const form = make({ primary_holder_pan_exempt: "Y" });
  ok(form);
  assert.equal(form.primary_holder_pan, undefined);
  bad({ ...form, primary_holder_kra_exempt_ref_no: "" }, "primary_holder_kra_exempt_ref_no", /required/);
});

test("demat: CDSL and NSDL each ask only for their own numbers", () => {
  const cdsl = make({ client_type: "D", default_dp: "CDSL" });
  const nsdl = make({ client_type: "D", default_dp: "NSDL" });
  ok(cdsl); ok(nsdl);
  assert.ok(cdsl.cdslcltid && !cdsl.nsdldpid);
  assert.ok(nsdl.nsdldpid && nsdl.cmbp_id && !nsdl.cdslcltid);
  bad({ ...cdsl, cdslcltid: "123" }, "cdslcltid", /16 characters/);
});

test("wrong lengths, codes, dates and repeats are refused", () => {
  const f = make({ bank_count: "2", account_no_2: "999999" });
  ok(f);
  bad({ ...f, tax_status: "98" }, "tax_status", /from the list/);
  bad({ ...f, state: "Maharashtra" }, "state", /at most|from the list/);
  bad({ ...f, email: `${"a".repeat(50)}@b.in` }, "email", /50 characters/);
  bad({ ...f, primary_holder_pan: "ABCDE12345" }, "primary_holder_pan", /PAN/);
  bad({ ...f, primary_holder_dob_incorporation: "1985-02-30" }, "primary_holder_dob_incorporation", /does not exist/);
  bad({ ...f, account_no_2: f.account_no_1, ifsc_code_2: f.ifsc_code_1 }, "account_no_2", /already/);
  bad({ ...f, default_bank: "4" }, "default_bank", /banks you entered/);
});

test("nominees: opt out, one, three, and a minor with a guardian", () => {
  ok(make({ nomination_opt: "N" }));
  const one = make({ nomination_opt: "Y", nominee_count: "1", ...nominee(1) });
  ok(one);
  ok(make({ nomination_opt: "Y", nominee_count: "3", ...nominee(1, { applicable: "40" }), ...nominee(2, { applicable: "30" }), ...nominee(3, { applicable: "30" }) }));
  bad({ ...one, nominee_1_applicable: "90" }, "nominee_1_applicable", /100%/);
  const kid = make({ nomination_opt: "Y", nominee_count: "1", ...nominee(1, { minor_flag: "Y", dob: "2020-01-01" }) });
  ok(kid);
  bad({ ...kid, nominee_1_guardian_pan: "" }, "nominee_1_guardian_pan", /required/);
});

test("answers to questions no longer asked are dropped, so a changed mind never reaches NSE", () => {
  const form = { ...make({ nomination_opt: "Y", nominee_count: "1", ...nominee(1) }), nomination_opt: "N" };
  assert.equal(F.cleanForm(form).nominee_1_name, undefined);
  assert.equal(A.uccRow(F.cleanForm(form), CODE).nominee_1_name, "");
});

// ── What is sent ──────────────────────────────────────────────────────────────────────────
test("the client row has exactly NSE's keys, NSE's dates and one default bank", () => {
  const row = A.uccRow(make({ bank_count: "2", default_bank: "2", account_no_2: "999999" }), CODE);
  assert.equal(A.uccRow(make({ country: "101" }), CODE).country, "INDIA"); // the name; NSE refused the code
  assert.deepEqual(Object.keys(row).sort(), [...UCC_KEYS].sort());
  assert.equal(row.primary_holder_dob_incorporation, "11/04/1985");
  assert.deepEqual([1, 2, 3].map((i) => row[`default_bank_flag_${i}`]), ["N", "Y", ""]);
  assert.equal(row.client_code, CODE);
});

test("FATCA: a person goes to FATCA, a minor under the guardian's PAN, an HUF or company to FATCA_COMMON", () => {
  const me = A.fatcaRow(make(), "primary");
  assert.equal(me.path, "registration/FATCA");
  assert.equal(me.row.pan_rp, PANS.primary_holder_pan);
  assert.equal(A.fatcaRow(minor(), "primary").row.pan_rp, PANS.guardian_pan);
  assert.equal(A.fatcaRow(make({ holding_nature: "JO", has_third_holder: "N" }), "second").row.pan_rp, PANS.second_holder_pan);
  assert.throws(() => A.fatcaRow(make(), "second"), /no second holder/);
  assert.equal(A.fatcaRow(huf(), "primary").path, "registration/FATCA_COMMON");

  const form = company({ ubo_appl: "Y", ubo_count: "2" });
  ok(form);
  const { path, row } = A.fatcaRow(form, "primary");
  assert.equal(path, "registration/FATCA_COMMON");
  assert.equal(row.ubo_details.length, 2);
  assert.deepEqual(Object.keys(row.ubo_details[0]).sort(), [...A.UBO_KEYS].sort());
  assert.equal(row.ubo_df, "Y");
  bad({ ...form, ubo_2_ubo_name: "" }, "ubo_2_ubo_name", /required/);
});

test("eLOG carries each holder's own recorded consent, and refuses to go without one", async () => {
  const joint = make({ holding_nature: "JO", has_third_holder: "N" });
  const row = A.elogRow(joint, CODE, { primary: CONSENT, second: { ip: "2001:db8::1", at: AT } });
  assert.equal(row.primary_holder_log_date, "01-JAN-27 01:40:05"); // India time
  assert.equal(row.second_holder_ip_address, "2001:db8::1");
  assert.equal(row.third_holder_pan, "");
  for (const second of [undefined, { ip: "", at: AT }, { ip: "1.1.1.1", at: "" }, { ip: "1.1.1.1", at: "2026-12-31 20:10:05" }, { ip: "1.1.1.1", at: "2999-01-01T00:00:00Z" }]) {
    const nse = fakeNse();
    const r = await step("elog", joint, nse, { consents: { primary: CONSENT, second } });
    assert.match(r.remark, /has not agreed yet/);
    assert.equal(nse.calls.length, 0);
  }
});

test("files go to their own upload API under our own file name", async () => {
  const nse = fakeNse();
  const file = { name: "../my scan.PDF", data: "JVBERi0=" };
  const form = make({ paperless_flag: "P" });
  for (const t of ["aof", "cheque_1", "poa", "fatca_image"]) assert.equal((await step(`file_${t}`, form, nse, { file })).status, "done");
  assert.deepEqual(nse.calls.map(([, , p]) => p), ["fileupload/AOFIMG", "fileupload/CANCELCHEQUE", "fileupload/POA_UPLOAD", "fileupload/FATCAIMG"]);
  assert.equal(nse.calls[0][1].file_name, "WC00000001_aof.pdf");
  assert.match((await step("file_cheque_2", form, nse, { file })).remark, /does not belong/);
  assert.match((await step("file_aof", form, nse, { file: { name: "a.exe", data: "x" } })).remark, /JPG/);
  const refused = await step("file_aof", form, fakeNse({ AOFIMG: () => ({ status: "101", message: "Invalid image" }) }), { file });
  assert.deepEqual([refused.status, refused.remark], ["failed", "Invalid image"]);
});

test("the steps are only the ones this investor needs", () => {
  assert.deepEqual(A.stepsFor(make()), ["ucc", "fatca_primary", "link"]);
  assert.deepEqual(A.stepsFor(make({ paperless_flag: "P" })), ["ucc", "fatca_primary", "file_aof", "link"]);
  assert.deepEqual(A.stepsFor(make({ holding_nature: "AS", has_third_holder: "Y" }), ["cheque_1"]), ["ucc", "fatca_primary", "fatca_second", "fatca_third", "file_cheque_1", "link"]);
});

// ── Registering, once ─────────────────────────────────────────────────────────────────────
test("a client is registered once, however often the step is run", async () => {
  const nse = fakeNse();
  assert.deepEqual(await step("ucc", make(), nse), { status: "done", ref: "77", remark: "" });
  assert.equal((await step("ucc", make(), nse)).status, "done");
  assert.equal(nse.names().filter((n) => n === "CLIENTCOMMON183").length, 1);
});

test("an incomplete form never reaches NSE", async () => {
  const nse = fakeNse();
  const r = await step("ucc", { ...make(), email: "" }, nse);
  assert.equal(r.status, "failed");
  assert.match(r.remark, /Email is required/);
  assert.equal(nse.calls.length, 0);
});

test("a lost reply: done when NSE has the client, unknown when it cannot say, never sent blind", async () => {
  const landed = fakeNse({ CLIENTCOMMON183: (body, _n, save) => { save({ ...body.reg_details[0], ucc_status: "INACTIVE" }); return timeout(); } });
  assert.equal((await step("ucc", make(), landed)).status, "done");
  const lost = await step("ucc", make(), fakeNse({ CLIENTCOMMON183: timeout }));
  assert.equal(lost.status, "unknown");
  const unread = fakeNse({ CLIENT_DETAIL_REPORT: timeout });
  assert.equal((await step("ucc", make(), unread)).status, "unknown");
  assert.ok(!unread.names().includes("CLIENTCOMMON183"), "not sent while NSE cannot say whether the code exists");
});

test("a code NSE holds under another PAN is refused", async () => {
  const nse = fakeNse({ CLIENT_DETAIL_REPORT: () => ({ response_status: "S", report_data: [{ client_code: CODE, primary_holder_pan: "ZZZPZ9999Z", ucc_status: "ACTIVE" }] }) });
  assert.match((await step("ucc", make(), nse)).remark, /another account/);
  assert.ok(!nse.names().includes("CLIENTCOMMON183"));
});

test("a PAN exempt client is recognised as ours only after we have sent the code", async () => {
  const held = { CLIENT_DETAIL_REPORT: () => ({ response_status: "S", report_data: [{ client_code: CODE, primary_holder_pan: "", ucc_status: "INACTIVE" }] }) };
  const form = make({ primary_holder_pan_exempt: "Y" });
  assert.equal((await step("ucc", form, fakeNse(held), { attempted: true })).status, "done");
  assert.equal((await step("ucc", form, fakeNse(held))).status, "failed");
});

test("NSE's refusals are kept as its own words, without a PAN", async () => {
  const no = await step("ucc", make(), fakeNse({ CLIENTCOMMON183: (b) => ({ reg_details: [{ ...b.reg_details[0], reg_status: "REG_FAILED", reg_remark: "NSE: INVALID PAN ABCPE1234F" }] }) }));
  assert.equal(no.status, "failed");
  assert.match(no.remark, /INVALID PAN ABXXXXXX4F/);
  const fatca = await step("fatca_primary", make(), fakeNse({ FATCA: () => ({ reg_details: [{ reg_status: "REG_FAILED", reg_remark: "INVALID TIN" }] }) }));
  assert.deepEqual([fatca.status, fatca.remark], ["failed", "INVALID TIN"]);
  const auth = await step("ucc", make(), fakeNse({ CLIENT_DETAIL_REPORT: () => { throw new NseError("Authentication failed", { status: 401, body: { status: "fail" } }); } }));
  assert.equal(auth.status, "failed");
});

test("approval links: one per holder, and NSE's error is an error", async () => {
  assert.deepEqual((await step("link", make(), fakeNse())).links, { primary: "https://nse.example/a", second: "https://nse.example/b" });
  assert.equal((await step("link", make(), fakeNse({ GET_LINK: () => ({ firstHolderLink: "", errorMessage: "No record" }) }))).status, "failed");
});

// ── Reading NSE back ──────────────────────────────────────────────────────────────────────
test("reconcile reports only what NSE says, per holder", async () => {
  const form = make({ holding_nature: "JO", has_third_holder: "N" });
  const row = {
    client_code: CODE, primary_holder_pan: PANS.primary_holder_pan, ucc_status: "INACTIVE", ucc_remediation: "NSE: second holder pending",
    first_holder_fatca_exists: "YES", second_holder_fatca_exists: "NO", first_holder_eLog_exists: "Y", first_holder_auth_status: "SUCCESS", second_holder_auth_status: "-",
    bank1_account_no: "123456789", bank1_ifsc: "HDFC0000001", bank1_status: "ACTIVE",
  };
  const nse = fakeNse({
    CLIENT_DETAIL_REPORT: () => ({ response_status: "S", report_data: [row] }),
    CLIENT_KYC_REPORT: () => ({ response_status: "S", report_data: [{ client_pan: PANS.primary_holder_pan, kyc_status: "S", status_remark: "KYC Validated" }, { client_pan: PANS.second_holder_pan, kyc_status: "F", status_remark: "NOT AVAILABLE" }] }),
    AOF_IMAGE_UPLOAD_REPORT: timeout,
  });
  const r = await A.reconcile({ form, code: CODE }, { post: nse.post });
  assert.equal(r.active, false);
  assert.equal(r.banks[0].account, "XXXX6789");
  assert.deepEqual([r.holders.primary.kyc, r.holders.primary.fatca, r.holders.primary.elog, r.holders.primary.auth], ["done", true, true, "done"]);
  assert.deepEqual([r.holders.second.kyc, r.holders.second.fatca, r.holders.second.auth], ["failed", false, "pending"]);
  assert.deepEqual(r.unread, ["AOF_IMAGE_UPLOAD_REPORT"]);
  assert.ok(!JSON.stringify(r).includes("123456789"), "no full account number");
});

test("reconcile looks back week by week to the registration day", async () => {
  const DAY = 86400000, now = Date.parse("2027-02-01T06:00:00Z"), asked = [];
  const post = async (path, body) => {
    if (path !== "reports/CLIENT_DETAIL_REPORT") return { response_status: "S", report_data: [] };
    asked.push(`${body.from_date} ${body.to_date}`);
    return { response_status: "S", report_data: asked.length === 3 ? [{ client_code: CODE, primary_holder_pan: make().primary_holder_pan, ucc_status: "Inactive" }] : [] };
  };
  const r = await A.reconcile({ form: make(), code: CODE, since: new Date(now - 20 * DAY).toISOString() }, { post, now });
  assert.equal(r.active, false);
  assert.deepEqual(asked, ["26-01-2027 01-02-2027", "19-01-2027 25-01-2027", "12-01-2027 18-01-2027"]);
  asked.length = 3;
  assert.equal(await A.reconcile({ form: make(), code: CODE, since: new Date(now - 2 * DAY).toISOString() }, { post, now }), null);
  assert.equal(asked.length, 4);
});

test("reconcile: no client is null, no answer is an error, another PAN is refused", async () => {
  assert.equal(await A.reconcile({ form: make(), code: CODE }, { post: fakeNse().post }), null);
  await assert.rejects(A.reconcile({ form: make(), code: CODE }, { post: timeout }), /unreachable/);
  const other = () => ({ response_status: "S", report_data: [{ client_code: CODE, primary_holder_pan: "ZZZPZ9999Z" }] });
  await assert.rejects(A.reconcile({ form: make(), code: CODE }, { post: fakeNse({ CLIENT_DETAIL_REPORT: other }).post }), /another account/);
});

test("KYC comes from NSE's KYC report: validated, failed, or unknown when NSE has no row", async () => {
  const says = (rows) => A.kycReport(make(), { post: fakeNse({ CLIENT_KYC_REPORT: () => ({ response_status: "S", report_data: rows }) }).post });
  assert.equal((await says([{ client_pan: PANS.primary_holder_pan, kyc_status: "S" }])).primary.status, "done");
  assert.equal((await says([{ client_pan: PANS.primary_holder_pan, kyc_status: "F" }])).primary.status, "failed");
  assert.equal((await says([])).primary.status, "unknown");
  assert.equal((await says([{ client_pan: "ZZZPZ9999Z", kyc_status: "S" }])).primary.status, "unknown");
  await assert.rejects(A.kycReport(make(), { post: timeout }), /unreachable/);
});

test("a PAN the KYC report does not list is settled by NSE's PAN check, and only a valid answer counts", async () => {
  const says = async (check, rows = []) => {
    const nse = fakeNse({ CLIENT_KYC_REPORT: () => ({ response_status: "S", report_data: rows }), KYC_CHECK: check });
    return { got: (await A.kycReport(make(), nse)).primary.status, asked: nse.calls.filter(([path]) => /KYC_CHECK/.test(path)).map(([, body]) => body.pan_no) };
  };
  const pan = PANS.primary_holder_pan;
  assert.deepEqual(await says(() => ({ kyc_status: "S", kyc_status_remark: "KYC Validated" })), { got: "done", asked: [pan] });
  assert.equal((await says(() => ({ kyc_status: "F", kyc_status_remark: "NOT AVAILABLE" }))).got, "unknown");
  assert.equal((await says(() => ({ kyc_status: "F", kyc_status_remark: "SERVICE NOT REACHABLE" }))).got, "unknown");
  assert.deepEqual(await says(() => { throw new Error("down"); }), { got: "unknown", asked: [pan, pan, pan] });
  let first = true;
  const hangsOnce = () => { if (first) { first = false; throw new Error("timeout"); } return { kyc_status: "S" }; };
  assert.deepEqual(await says(hangsOnce), { got: "done", asked: [pan, pan] });
  const words = async (kyc_status, kyc_status_remark) => (await A.kycReport(make(), fakeNse({ CLIENT_KYC_REPORT: () => ({ response_status: "S", report_data: [] }), KYC_CHECK: () => ({ kyc_status, kyc_status_remark }) }))).primary;
  assert.deepEqual(await words("S", "KYC Validated"), { status: "done", remark: "KYC Validated" });
  assert.deepEqual(await words("F", "NOT AVAILABLE"), { status: "unknown", remark: "NOT AVAILABLE" });
  // The report's own refusal is never overruled.
  assert.deepEqual(await says(() => ({ kyc_status: "S" }), [{ client_pan: pan, kyc_status: "F" }]), { got: "failed", asked: [] });
});

test("a correction is sent again only for our own, still inactive client", async () => {
  const held = (ucc_status, primary_holder_pan = make().primary_holder_pan) => fakeNse({ CLIENT_DETAIL_REPORT: () => ({ response_status: "S", report_data: [{ client_code: CODE, primary_holder_pan, ucc_status }] }) });
  const nse = held("Inactive");
  await A.modifyClient(make({ account_no_1: "0099990000001234" }), CODE, nse);
  const row = nse.calls.find(([n]) => n === "CLIENTCOMMON183")[1].reg_details[0];
  assert.deepEqual([row.client_code, row.account_no_1], [CODE, "0099990000001234"]); // zeros in front stay
  for (const no of [held("Active"), held("Inactive", "ZZZPZ9999Z"), fakeNse()]) {
    await assert.rejects(A.modifyClient(make(), CODE, no), /cannot be corrected here/);
    assert.ok(!no.names().includes("CLIENTCOMMON183"));
  }
});

test("after registration: fresh KYC, resend, and bank changes", async () => {
  const nse = fakeNse({
    EKYCREG: () => ({ link: "https://nse.example/ekyc", message: "" }),
    RESEND_COMM: () => ({ response_status: "S" }),
    CLIENTBANKDTL: (b) => ({ bank_dtl: [{ ...b.bank_dtl[0], status: b.bank_dtl[0].account_no === "1" ? "REG_FAILED" : "REG_SUCCESS", error_remark: "BANK NOT FOUND" }] }),
  });
  assert.equal(await A.freshKyc(make(), "primary", "B", nse), "https://nse.example/ekyc");
  await assert.rejects(A.freshKyc(make(), "primary", "ZZ", nse), /AMC/);
  await A.resend(CODE, nse);
  const bank = { account_type: "SB", account_no: "555", ifsc_code: "hdfc0000001", default_bank_flag: "Y" };
  await A.changeBank(CODE, "ADD", bank, nse);
  assert.equal(nse.calls.at(-1)[1].bank_dtl[0].ifsc_code, "HDFC0000001");
  await assert.rejects(A.changeBank(CODE, "DEL", { ...bank, account_no: "1" }, nse), /BANK NOT FOUND/);
  await assert.rejects(A.changeBank(CODE, "ADD", { ...bank, ifsc_code: "X" }, nse), /Check the account/);
});

test("test and real NSE cannot be mixed up, and nothing is sent when they are", async () => {
  const keep = { ...process.env };
  const sent = [];
  const http = { post: async (url) => { sent.push(new URL(url).hostname); return { status: 200, data: "{}" }; } };
  try {
    Object.assign(process.env, { NSE_LOGIN_ID: "u", NSE_MEMBER_CODE: "1", NSE_MEMBER_KEY: "k", NSE_API_SECRET: "s", NODE_ENV: "test" });
    const go = async (env, base, mode = "test") => {
      Object.assign(process.env, { NSE_ENV: env, NSE_BASE_URL: base, NODE_ENV: mode });
      return nsePost("x", {}, { http });
    };
    await go("", ""); await go("uat", ""); await go("", "https://api.wealthcrop.in");
    assert.deepEqual(sent, ["www.nseinvest.com", "nseinvestuat.nseindia.com", "api.wealthcrop.in"]);
    await assert.rejects(go("uat", "https://api.wealthcrop.in"), /different NSE systems/);
    await assert.rejects(go("", "https://nseinvestuat.nseindia.com"), /different NSE systems/);
    await assert.rejects(go("uat", "", "production"), /production server/);
    assert.equal(sent.length, 3);
  } finally { process.env = keep; }
});

// ── The routes ────────────────────────────────────────────────────────────────────────────
test("routes: the field list is open, the rest needs the service secret, and a closed exchange sends nothing", async () => {
  const express = require("express");
  const keep = { ...process.env };
  const app = express();
  app.use(express.json());
  app.use(require("../src/route/all-routes/NseOnboardingRoutes"));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = (op, body, secret) => fetch(`${url}/internal/nse/onboarding/${op}`, { method: "POST", headers: { "Content-Type": "application/json", ...(secret && { "X-Order-Sync-Secret": secret }) }, body: JSON.stringify(body) });
  try {
    const schema = await (await fetch(`${url}/nse/onboarding/schema`)).json();
    assert.equal(schema.fields.length, F.fields.length);
    delete process.env.ORDER_SYNC_SECRET;
    assert.equal((await call("check", {}, "s")).status, 503);
    process.env.ORDER_SYNC_SECRET = "s";
    assert.equal((await call("check", {}, "wrong")).status, 403);
    const check = (await (await call("check", { form: make() }, "s")).json()).data;
    assert.deepEqual([check.errors, check.steps, check.people[0].name], [{}, ["ucc", "fatca_primary", "link"], "ASHA RAO"]);
    delete process.env.NSE_LOGIN_ID;
    assert.equal((await call("step", { step: "ucc", form: make(), code: CODE }, "s")).status, 503);
    assert.equal((await call("constructor", {}, "s")).status, 404);
  } finally { process.env = keep; server.close(); }
});

test("the first form is filled from the investor's own record, and nothing is assumed", () => {
  const inv = {
    name: "Asha Kumari Rao", email: "a@b.in", phone: "+91 9876543210",
    profile: { dob: "1990-04-11", gender: "female", occupation: "employed", pan_number: "abcpe1234f", address_line1: "12 Long Street", city: "Pune", state: "Maharashtra", pincode: "411001", birth_place: "Nagpur", birth_country: "IN" },
    bank_accounts: [{ account_number: "123456789012", ifsc_code: "HDFC0000001", account_type: "SB" }, { account_number: "5555555555", ifsc_code: "bad" }],
  };
  const f = A.seedForm(inv);
  assert.deepEqual([f.primary_holder_pan, f.gender, f.state, f.city, f.indian_mobile_no, f.primary_holder_dob_incorporation, f.bank_count], ["ABCPE1234F", "F", "MA", "PUNE", "9876543210", "1990-04-11", "2"]);
  assert.equal(f.ifsc_code_2, undefined);
  for (const k of ["nomination_opt", "paperless_flag", "primary_fatca_pep_flag", "primary_holder_kyc_type", "email_declaration_flag"]) assert.equal(f[k], undefined, k);
  assert.deepEqual(Object.keys(A.seedForm({})).sort(), ["holding_nature", "primary_holder_pan_exempt", "tax_status"]);
  const named = A.seedForm({ ...inv, nominees: [{ name: "Ravi Rao", relation: "BROTHER", percentage: 100, dob: "1990-01-02" }] });
  assert.equal(named.nominee_1_name, "RAVI RAO");
  assert.equal(named.nominee_1_dob, "1990-01-02");
});
