// The full NSE account application: every investor type in NSE's tax status master. One list of
// fields drives everything: the website draws its form from it, this server validates with it, the
// payloads in nseApplication.js are read out of it, and docs/NSE_ONBOARDING_REQUIREMENTS.md is
// printed from it.
//
// A field's key is NSE's own request key, so nothing is mapped by hand. `doc` = [API document page,
// web file document page, field number]. Conditions are "key=A|B" or "key!=A|B"; all must hold.
// Where the two documents disagree the API document wins (client, 2027-01-01), except where its
// extra rule is listed in that document.
const { TAX_STATUS, COUNTRY, FATCA_COUNTRY } = require("./nseMasters");

const s = (v) => (v == null ? "" : String(v).trim());
const opts = (o) => Object.entries(o).sort(([a], [b]) => a.localeCompare(b)).map(([value, label]) => ({ value, label: `${label}` }));
const byName = (o) => Object.entries(o).map(([value, label]) => ({ value, label })).sort((a, b) => (b.label === "INDIA") - (a.label === "INDIA") || a.label.localeCompare(b.label));

// What each tax status means for the form. NSE's FATCA table marks these Retail; the rest are
// Corporate, i.e. non-individual (web file p.42-44). "NRI" = the names that start so.
const INDIVIDUAL = ["01", "11", "21", "24", "41", "61", "62", "70", "77", "78"];
const MINOR = ["02", "26", "28", "42"];
const HUF = ["03", "27", "29"];
const NRI = ["11", "21", "24", "26", "27", "28", "29"];
const NON_RESIDENT = [...NRI, "22", "23", "25", "41", "42", "43", "44", "45", "46", "55", "56", "57", "61", "62", "70", "77", "78"];
const kindOf = (t) => (INDIVIDUAL.includes(t) ? "individual" : MINOR.includes(t) ? "minor" : HUF.includes(t) ? "huf" : TAX_STATUS[t] ? "entity" : "");
// The client and FATCA tax tables number these two differently, and FATCA has no Local Authority.
const FATCA_TAX = { 75: "14", 76: "75", 79: "" };
const fatcaTax = (t) => FATCA_TAX[t] ?? t;

const LISTS = {
  yn: [{ value: "Y", label: "Yes" }, { value: "N", label: "No" }],
  tax_status: opts(TAX_STATUS),
  tax_status_person: opts(Object.fromEntries(INDIVIDUAL.map((k) => [k, TAX_STATUS[k]]))),
  country: byName(COUNTRY),
  fatca_country: byName(FATCA_COUNTRY),
  gender: opts({ M: "Male", F: "Female", O: "Other", T: "Transgender" }),
  occupation: opts({ "01": "Business", "02": "Services", "03": "Professional", "04": "Agriculture", "05": "Retired", "06": "Housewife", "07": "Student", "08": "Others" }),
  holding: [{ value: "SI", label: "Single" }, { value: "JO", label: "Joint" }, { value: "AS", label: "Anyone or Survivor" }],
  exempt: opts({
    "01": "Sikkim resident", "02": "Transactions carried out on behalf of State Govt", "03": "Transactions carried out on behalf of Central Govt",
    "04": "Court appointed officials", "05": "UN entity / multilateral agency exempt from paying tax in India", "06": "Official liquidator",
    "07": "Court receiver", "08": "Investment in mutual funds up to Rs. 50,000 p.a. including SIP",
  }),
  kyc: [{ value: "K", label: "KRA compliant" }, { value: "C", label: "CKYC compliant" }, { value: "B", label: "Biometric KYC" }, { value: "E", label: "Aadhaar eKYC PAN" }],
  client_type: [{ value: "P", label: "Physical (units held in folio)" }, { value: "D", label: "Demat" }],
  dp: [{ value: "CDSL", label: "CDSL" }, { value: "NSDL", label: "NSDL" }],
  account: [{ value: "SB", label: "Savings bank" }, { value: "CB", label: "Current bank" }, { value: "NE", label: "NRE account" }, { value: "NO", label: "NRO account" }],
  pay: opts({ "01": "Cheque", "02": "Direct credit", "03": "ECS", "04": "NEFT", "05": "RTGS" }),
  communication: [{ value: "E", label: "Email" }, { value: "P", label: "Physical" }, { value: "M", label: "Mobile" }],
  paperless: [{ value: "Z", label: "Paperless (each holder agrees online)" }, { value: "P", label: "Paper (upload the signed form)" }],
  declaration: [
    { value: "SE", label: "Self" }, { value: "SP", label: "Spouse" }, { value: "DC", label: "Dependent children" }, { value: "DS", label: "Dependent siblings" },
    { value: "DP", label: "Dependent parents" }, { value: "GD", label: "Guardian" }, { value: "PM", label: "PMS" }, { value: "CD", label: "Custodian" }, { value: "PO", label: "POA" },
  ],
  state: byName({
    AN: "Andaman & Nicobar", AP: "Andhra Pradesh", AR: "Arunachal Pradesh", AS: "Assam", BH: "Bihar", CH: "Chandigarh", CG: "Chhattisgarh", DN: "Dadra and Nagar Haveli", DD: "Daman and Diu",
    GO: "Goa", GU: "Gujarat", HA: "Haryana", HP: "Himachal Pradesh", JM: "Jammu & Kashmir", JK: "Jharkhand", KA: "Karnataka", KE: "Kerala", LD: "Lakshadweep", MP: "Madhya Pradesh", MA: "Maharashtra",
    MN: "Manipur", ME: "Meghalaya", MI: "Mizoram", NA: "Nagaland", ND: "New Delhi", OR: "Odisha", OH: "Others", PO: "Pondicherry", PU: "Punjab", RA: "Rajasthan", SI: "Sikkim", TN: "Tamil Nadu",
    TG: "Telangana", TR: "Tripura", UP: "Uttar Pradesh", UL: "Uttarakhand", WB: "West Bengal",
  }),
  // FATCA's own state codes: not the ones above.
  fatca_state: byName({
    AN: "Andaman & Nicobar", AP: "Andhra Pradesh", AR: "Arunachal Pradesh", AS: "Assam", BR: "Bihar", CG: "Chattisgarh", CH: "Chandigarh", DD: "Daman & Diu", DL: "Delhi", DN: "Dadra and Nagar Haveli",
    GA: "Goa", GJ: "Gujarat", HP: "Himachal Pradesh", HR: "Haryana", JH: "Jharkhand", JK: "Jammu & Kashmir", KA: "Karnataka", KL: "Kerala", LD: "Lakshadweep", MH: "Maharashtra", ML: "Meghalaya",
    MN: "Manipur", MP: "Madhya Pradesh", MZ: "Mizoram", NL: "Nagaland", OR: "Orissa", PB: "Punjab", PY: "Pondicherry", RJ: "Rajasthan", SK: "Sikkim", TN: "Tamil Nadu", TE: "Telangana", TR: "Tripura",
    UA: "Uttarakhand", UP: "Uttar Pradesh", WB: "West Bengal", XX: "Others",
  }),
  guardian_relation: [{ value: "06", label: "Father" }, { value: "13", label: "Mother" }, { value: "23", label: "Court appointed legal guardian" }],
  relation: "AUNT|BROTHER-IN-LAW|BROTHER|DAUGHTER|DAUGHTER-IN-LAW|FATHER|FATHER-IN-LAW|GRAND DAUGHTER|GRAND FATHER|GRAND MOTHER|GRAND SON|MOTHER-IN-LAW|MOTHER|NEPHEW|NIECE|SISTER|SISTER-IN-LAW|SON|SON-IN-LAW|SPOUSE|UNCLE|OTHERS"
    .split("|").map((label, i) => ({ value: String(i + 1).padStart(2, "0"), label })),
  nominee_id: [{ value: "1", label: "PAN" }, { value: "2", label: "Aadhaar (last 4 digits)" }, { value: "3", label: "Driving license" }, { value: "4", label: "OCI / Passport" }],
  nominee_auth: [{ value: "O", label: "OTP authentication" }, { value: "W", label: "Wet signature" }],
  address_type: opts({ 1: "Residential or business", 2: "Residential", 3: "Business", 4: "Registered office", 5: "Unspecified" }),
  tin_type: opts({
    A: "Passport", B: "Election ID card", C: "PAN card", C1: "Company identification number", D: "ID card", E: "Driving license", E1: "Global entity identification number", G: "UIDAI / Aadhaar letter",
    G1: "US GIIN", H: "NREGA job card", O: "Others", T: "TIN (tax payer identification)", X: "Not categorized", J: "Student visa", K: "Diplomat visa", F: "Dependent visa", I: "Social security ID card",
    M: "Mariner / seafarer (continuous discharge certificate)", S: "Sportsperson / professional (appropriate visa)",
  }),
  wealth: opts({ "01": "Salary", "02": "Business income", "03": "Gift", "04": "Ancestral property", "05": "Rental income", "06": "Prize money", "07": "Royalty", "08": "Other" }),
  income: opts({ 31: "Below 1 lakh", 32: "1 to 5 lakh", 33: "5 to 10 lakh", 34: "10 to 25 lakh", 35: "25 lakh to 1 crore", 36: "Above 1 crore" }),
  pep: [{ value: "N", label: "No" }, { value: "Y", label: "Yes" }, { value: "R", label: "Relative of a politically exposed person" }],
  fatca_occupation: opts({
    "01": "Business", "02": "Service", "03": "Professional", "04": "Agriculturist", "05": "Retired", "06": "Housewife", "07": "Student", "08": "Others", "09": "Doctor",
    41: "Private sector service", 42: "Public sector service", 43: "Forex dealer", 44: "Government service", 99: "Unknown / not applicable",
  }),
  corp_services: opts({ "01": "Foreign exchange / money changer services", "02": "Gaming / gambling / lottery services", "03": "Money lending / pawning" }),
  exemption: opts({
    A: "Organization exempt from tax under section 501(a), or an individual retirement plan", B: "The United States or any of its agencies", C: "A state", D: "A corporation with stock regularly traded",
    E: "A member of the same expanded affiliated group as D", F: "A dealer in securities", G: "A real estate investment trust", H: "A regulated investment company", I: "A common trust fund", J: "A bank (section 581)",
    K: "A broker", L: "A trust exempt under section 664 or 4947(a)(1)", M: "A tax exempt trust under a 403(b) or 457(g) plan", N: "Not applicable",
  }),
  ffi: [{ value: "FFI", label: "FFI" }, { value: "DRNFE", label: "DRNFE" }, { value: "NA", label: "Not applicable" }],
  giin_na: [{ value: "AF", label: "Applied for" }, { value: "NR", label: "Not required to apply for" }, { value: "NO", label: "Not obtained: non-participating FI" }],
  giin_exempt: opts({
    1: "Governmental entity", 2: "Treaty qualified / participation retirement fund", 3: "Non-public fund of the armed forces", 4: "Indian FI solely because it is an investment entity", 5: "Qualified credit card issuer",
    6: "Investment advisors", 7: "Exempt collective investment vehicle", 8: "Trustee of an Indian trust", 9: "FI with a local client base", 10: "Non-registering local banks", 11: "FFI with only low-value accounts",
    12: "Sponsored investment entity and controlled foreign corporation", 13: "Sponsored", 14: "Owner documented FFI",
  }),
  // NSE refers to an "NFE Category master" that neither document contains; these four codes are
  // the only ones either document names (NATURE_BUS rule).
  nfe: [{ value: "L", label: "Listed company" }, { value: "RL", label: "Related to a listed company" }, { value: "A", label: "Active NFE" }, { value: "P", label: "Passive NFE" }],
  active_nfe: opts({
    "01": "Less than 50% of income and assets are passive", "02": "Governmental entity, international organization or central bank", "03": "Holding company of a non-financial group",
    "04": "Start-up, not yet operating (within 24 months)", "05": "Liquidating or reorganizing", "06": "Financing and hedging for a non-financial group", "07": "Charitable, religious, educational or similar Indian organization",
  }),
  exchange: [{ value: "B", label: "BSE" }, { value: "N", label: "NSE" }, { value: "O", label: "Others" }],
  ubo_code: opts({
    C01: "Legal person: ownership", C02: "Legal person: other means", C03: "Legal person: senior managing official", C04: "Trust: settlor", C05: "Trust: trustee", C06: "Trust: protector", C07: "Trust: beneficiary",
    C08: "Trust: other", C09: "Other arrangement: settlor equivalent", C10: "Other arrangement: trustee equivalent", C11: "Other arrangement: protector equivalent", C12: "Other arrangement: beneficiary equivalent",
    C13: "Other arrangement: other equivalent", C14: "Unknown",
  }),
  ubo_gender: opts({ M: "Male", F: "Female", O: "Other" }),
  ubo_category: [{ value: "UBO", label: "UBO (beneficial owner)" }, { value: "SMO", label: "SMO (senior managing official)" }],
  bank_slot: [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `Bank ${n}` })),
  one_to_5: [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) })),
  one_to_4: [1, 2, 3, 4].map((n) => ({ value: String(n), label: String(n) })),
  one_to_3: [1, 2, 3].map((n) => ({ value: String(n), label: String(n) })),
};
const FATCA_OCC_TYPE = { "01": "B", "02": "S", "03": "S", "04": "S", "05": "O", "06": "O", "07": "O", "08": "O", "09": "S", 41: "S", 42: "S", 43: "B", 44: "S", 99: "O" };

const FORMAT = {
  date: [/^\d{4}-\d{2}-\d{2}$/, "Enter a date"],
  pan: [/^[A-Z]{5}\d{4}[A-Z]$/, "Enter a valid PAN, e.g. ABCPE1234F"],
  ifsc: [/^[A-Z]{4}0[A-Z0-9]{6}$/, "IFSC must look like SBIN0001234"],
  email: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter a valid email"],
  mobile: [/^[6-9]\d{9}$/, "Enter a 10-digit mobile number"],
  digits: [/^\d+$/, "Digits only"],
  pin: [/^[1-9]\d{5}$/, "Enter a 6-digit pincode"],
  name: [/^[A-Za-z][A-Za-z0-9 .,&'()/-]*$/, "English letters only"],
  text: [/^[\x20-\x7E]*$/, "English letters, numbers and punctuation only"],
  amount: [/^\d{1,17}(\.\d{1,2})?$/, "Enter an amount, e.g. 150.25"],
  percent: [/^([1-9]\d?|100)$/, "Enter a whole number from 1 to 100"],
  share: [/^(\d{1,2}|100)$/, "Enter a whole number from 0 to 100"],
};

// ── The fields ────────────────────────────────────────────────────────────────────────────
const fields = [];
let stage = "";
/** [key, label, type or list name, { max, req, when, doc, ours }]. `ours`: not an NSE key, it only shapes the form. */
const add = (key, label, type, o = {}) => fields.push({ key, label, stage, ...(LISTS[type] ? { type: "select", list: type } : { type }), max: 120, ...o });

const JOINT = "holding_nature=JO|AS";
const THIRD = [JOINT, "has_third_holder=Y"];
const HOLDERS = {
  primary: { label: "", when: [] },
  second: { label: "Second holder", when: [JOINT] },
  third: { label: "Third holder", when: THIRD },
  guardian: { label: "Guardian", when: ["kind=minor"] },
};

stage = "type";
add("tax_status", "Tax status", "tax_status", { max: 5, req: true, doc: [34, 7, 5] });
add("holding_nature", "Holding nature", "holding", { max: 5, req: true, doc: [35, 7, 9] });
add("has_third_holder", "Is there a third holder?", "yn", { max: 1, when: [JOINT], req: true, ours: "NSE asks for the third holder's details only when there is one" });
add("client_type", "How units are held", "client_type", { max: 1, req: true, doc: [36, 10, 34] });
add("paperless_flag", "Onboarding", "paperless", { max: 1, req: true, doc: [40, 15, 108] });

const identity = (h, panNo, exNo, catNo, kycNo, refNo, page) => {
  const { when } = HOLDERS[h];
  const pre = h === "guardian" ? "guardian" : `${h}_holder`;
  const name = h === "primary" ? "" : `${HOLDERS[h].label} `;
  add(`${pre}_pan_exempt`, `${name}PAN exempt?`, "yn", { max: 1, req: true, when, doc: [page[0], page[1], exNo] });
  add(`${pre}_pan`, `${name}PAN`, "pan", { max: 10, upper: true, req: true, when: [...when, `${pre}_pan_exempt=N`], doc: [36, 9, panNo] });
  add(`${pre}_exempt_category`, `${name}PAN exempt category`, "exempt", { max: 2, req: true, when: [...when, `${pre}_pan_exempt=Y`], doc: [36, 9, catNo] });
  add(h === "guardian" ? "guardian_exempt_ref_no" : `${pre}_kra_exempt_ref_no`, `${name}KRA exempt reference number (PEKRN)`, "text", { max: 10, upper: true, req: true, when: [...when, `${pre}_pan_exempt=Y`], doc: [40, 14, refNo] });
  add(`${pre}_kyc_type`, `${name}KYC type`, "kyc", { max: 1, req: h === "primary", when, doc: [40, 14, kycNo] });
  add(`${pre}_ckyc_number`, `${name}CKYC number`, "digits", { max: 14, req: true, when: [...when, `${pre}_kyc_type=C`], doc: [40, 14, kycNo + 1] });
};

stage = "personal";
add("primary_holder_first_name", "First name / name of entity", "name", { max: 70, upper: true, req: true, doc: [34, 7, 2] });
add("primary_holder_middle_name", "Middle name", "name", { max: 70, upper: true, when: ["kind=individual|minor"], doc: [34, 7, 3] });
add("primary_holder_last_name", "Last name", "name", { max: 70, upper: true, when: ["kind=individual|minor"], doc: [34, 7, 4] });
add("gender", "Gender", "gender", { max: 1, req: true, when: ["kind=individual|minor"], doc: [35, 7, 6] });
add("primary_holder_dob_incorporation", "Date of birth / incorporation", "date", { max: 10, req: true, doc: [35, 7, 7] });
add("occupation_code", "Occupation", "occupation", { max: 5, req: true, doc: [35, 7, 8] });
identity("primary", 26, 22, 30, 94, 102, [35, 8]);
add("aadhaar_updated", "Aadhaar updated?", "yn", { max: 1, when: ["kind=individual|minor"], doc: [40, 15, 106] });
add("mapin_id", "MAPIN ID", "text", { max: 16, doc: [40, 15, 107] });
add("lei_no", "LEI number", "text", { max: 20, upper: true, when: ["kind=entity|huf"], doc: [40, 15, 109] });
add("lei_validity", "LEI valid until", "date", { max: 10, req: true, when: ["kind=entity|huf", "lei_no!="], doc: [41, 15, 110], future: true });

stage = "holders";
add("guardian_first_name", "Guardian first name", "name", { max: 120, upper: true, req: true, when: ["kind=minor"], doc: [35, 8, 18] });
add("guardian_middle_name", "Guardian middle name", "name", { max: 120, upper: true, when: ["kind=minor"], doc: [35, 8, 19] });
add("guardian_last_name", "Guardian last name", "name", { max: 120, upper: true, when: ["kind=minor"], doc: [35, 8, 20] });
add("guardian_dob", "Guardian date of birth", "date", { max: 10, req: true, when: ["kind=minor"], doc: [35, 8, 21] });
add("guardian_relation", "Guardian relationship", "guardian_relation", { max: 2, req: true, when: ["kind=minor"], doc: [41, 16, 121] });
identity("guardian", 29, 25, 33, 100, 105, [36, 9]);
for (const [h, n, dob, kyc, pan, ex, cat, ref, mail] of [["second", 10, 16, 96, 27, 23, 31, 103, 113], ["third", 13, 17, 98, 28, 24, 32, 104, 117]]) {
  const { when, label } = HOLDERS[h];
  add(`${h}_holder_first_name`, `${label} first name`, "name", { max: 70, upper: true, req: true, when, doc: [35, 7, n] });
  add(`${h}_holder_middle_name`, `${label} middle name`, "name", { max: 70, upper: true, when, doc: [35, 8, n + 1] });
  add(`${h}_holder_last_name`, `${label} last name`, "name", { max: 70, upper: true, when, doc: [35, 8, n + 2] });
  add(`${h}_holder_dob`, `${label} date of birth`, "date", { max: 10, req: true, when, doc: [35, 8, dob] });
  identity(h, pan, ex, cat, kyc, ref, [35, 8]);
  add(`${h}_holder_email`, `${label} email`, "email", { max: 50, req: true, when, doc: [41, 15, mail] });
  add(`${h}_holder_email_declaration`, `${label} email belongs to`, "declaration", { max: 2, req: true, when, doc: [41, 15, mail + 1] });
  add(`${h}_holder_mobile`, `${label} mobile`, "mobile", { max: 10, req: true, when, doc: [41, 15, mail + 2] });
  add(`${h}_holder_mobile_declaration`, `${label} mobile belongs to`, "declaration", { max: 2, req: true, when, doc: [41, 15, mail + 3] });
}

stage = "contact";
const RESIDENT = ["nri=N"];
add("email", "Email", "email", { max: 50, req: true, doc: [39, 13, 80] });
add("email_declaration_flag", "Email belongs to", "declaration", { max: 2, req: true, doc: [41, 15, 112] });
add("indian_mobile_no", "Indian mobile number", "mobile", { max: 10, req: RESIDENT, doc: [40, 14, 93] });
add("mobile_declaration_flag", "Mobile belongs to", "declaration", { max: 2, req: true, doc: [41, 15, 111] });
add("communication_mode", "Communication mode", "communication", { max: 1, req: true, doc: [39, 13, 81] });
for (const [i, n] of [[1, 69], [2, 70], [3, 71]]) add(`address_${i}`, `Address line ${i}`, "text", { max: 120, req: RESIDENT, doc: [38, 12, n] });
add("city", "City", "text", { max: 35, upper: true, req: RESIDENT, doc: [39, 12, 72] });
add("state", "State", "state", { max: 5, req: RESIDENT, doc: [39, 12, 73] });
add("pincode", "Pincode", "pin", { max: 6, req: RESIDENT, doc: [39, 12, 74] });
add("country", "Country", "country", { max: 35, req: true, doc: [39, 12, 75] });
for (const [k, label, n] of [["resi_phone", "Residence phone", 76], ["resi_fax", "Residence fax", 77], ["office_phone", "Office phone", 78], ["office_fax", "Office fax", 79]]) add(k, label, "digits", { max: 15, doc: [39, 13, n] });
const ABROAD = ["non_resident=Y"];
const NRI_ONLY = ["nri=Y"];
add("foreign_address_1", "Foreign address line 1", "text", { max: 40, req: NRI_ONLY, when: ABROAD, doc: [39, 13, 82] });
add("foreign_address_2", "Foreign address line 2", "text", { max: 40, when: ABROAD, doc: [39, 13, 83] });
add("foreign_address_3", "Foreign address line 3", "text", { max: 40, when: ABROAD, doc: [39, 13, 84] });
add("foreign_address_city", "Foreign city", "text", { max: 35, req: NRI_ONLY, when: ABROAD, doc: [39, 13, 85] });
add("foreign_address_pincode", "Foreign postal code", "text", { max: 10, req: NRI_ONLY, when: ABROAD, doc: [39, 13, 86] });
add("foreign_address_state", "Foreign state", "text", { max: 50, req: NRI_ONLY, when: ABROAD, doc: [39, 13, 87] });
add("foreign_address_country", "Foreign country", "country", { max: 100, req: NRI_ONLY, when: ABROAD, doc: [39, 13, 88] });
for (const [k, label, n] of [["foreign_address_resi_phone", "Foreign residence phone", 89], ["foreign_address_fax", "Foreign residence fax", 90], ["foreign_address_off_phone", "Foreign office phone", 91], ["foreign_address_off_fax", "Foreign office fax", 92]]) add(k, label, "digits", { max: 15, when: ABROAD, doc: [39, 13, n] });

stage = "demat";
const DEMAT = ["client_type=D"];
add("pms", "PMS account?", "yn", { max: 1, req: true, when: DEMAT, doc: [36, 10, 35] });
add("default_dp", "Default depository", "dp", { max: 4, req: true, when: DEMAT, doc: [36, 10, 36] });
add("cdsl_dpid", "CDSL DP ID", "digits", { max: 8, len: 8, req: true, when: [...DEMAT, "default_dp=CDSL"], doc: [36, 10, 37] });
add("cdslcltid", "CDSL client ID (16 digits)", "digits", { max: 16, len: 16, req: true, when: [...DEMAT, "default_dp=CDSL"], doc: [36, 10, 38] });
add("cmbp_id", "CMBP ID", "text", { max: 16, req: true, when: [...DEMAT, "default_dp=NSDL"], doc: [36, 10, 39] });
add("nsdldpid", "NSDL DP ID", "text", { max: 8, len: 8, upper: true, req: true, when: [...DEMAT, "default_dp=NSDL"], doc: [37, 10, 40] });
add("nsdlcltid", "NSDL client ID", "digits", { max: 8, len: 8, req: true, when: [...DEMAT, "default_dp=NSDL"], doc: [37, 10, 41] });

stage = "bank";
/** "count is at least n" as a condition. */
const atLeast = (key, n, max) => `${key}=${Array.from({ length: max - n + 1 }, (_, i) => n + i).join("|")}`;
add("bank_count", "Number of bank accounts", "one_to_5", { max: 1, req: true, ours: "How many of NSE's five bank slots are used" });
add("default_bank", "Default bank", "bank_slot", { max: 1, req: true, ours: "Sets default_bank_flag_1 to _5" });
for (let i = 1; i <= 5; i++) {
  const when = [atLeast("bank_count", i, 5)];
  const n = 42 + (i - 1) * 5;
  const page = [i < 4 ? 37 : 38, i < 3 ? 10 : 11];
  add(`account_type_${i}`, `Bank ${i} account type`, "account", { max: 2, req: true, when, doc: [...page, n] });
  add(`account_no_${i}`, `Bank ${i} account number`, "digits", { max: 40, req: true, when, doc: [...page, n + 1] });
  add(`micr_no_${i}`, `Bank ${i} MICR`, "digits", { max: 9, len: 9, when, doc: [...page, n + 2] });
  add(`ifsc_code_${i}`, `Bank ${i} IFSC`, "ifsc", { max: 11, upper: true, req: true, when, doc: [...page, n + 3] });
}
add("cheque_name", "Cheque name", "name", { max: 35, doc: [38, 12, 67] });
add("div_pay_mode", "Dividend pay mode", "pay", { max: 2, req: true, doc: [38, 12, 68] });

stage = "fatca";
const PERSON = ["kind=individual|minor"];
const GROUP = ["kind=huf|entity"];
const ENTITY = ["kind=entity"];
const fatca = (h) => {
  const when = HOLDERS[h].when;
  const pre = (k) => `${h}_fatca_${k}`;
  const label = (t) => (h === "primary" ? t : `${HOLDERS[h].label}: ${t.charAt(0).toLowerCase()}${t.slice(1)}`);
  const put = (k, text, type, page, no, o = {}) => add(pre(k), label(text), type, { ...o, when: [...when, ...(o.when || [])], doc: [page, 27, no] });
  if (h !== "primary") put("tax_status", "Tax status", "tax_status_person", 75, 7, { max: 3, req: true });
  put("fr_name", "Father's name", "name", 75, 5, { max: 70, upper: true, ...(h === "primary" ? { when: PERSON } : {}) });
  put("sp_name", "Spouse's name", "name", 75, 6, { max: 70, upper: true, ...(h === "primary" ? { when: PERSON } : {}) });
  put("addr_type", "Address type", "address_type", 75, 9, { max: 1, req: true });
  put("po_bir_inc", "Place of birth / incorporation", "text", 75, 10, { max: 60, upper: true, req: true });
  put("co_bir_inc", "Country of birth / incorporation", "fatca_country", 75, 11, { max: 50, req: true });
  for (let i = 1; i <= 4; i++) {
    const shown = i === 1 ? [] : i === 2 ? [] : [`${pre(`tax_res${i - 1}`)}!=`];
    put(`tax_res${i}`, i === 1 ? "Country of tax residence" : `Other country of tax residence ${i - 1}`, "fatca_country", 76, 9 + i * 3, { max: 50, req: i === 1, when: shown });
    const given = i === 1 ? [] : [...shown, `${pre(`tax_res${i}`)}!=`];
    put(`tpin${i}`, i === 1 ? "Tax payer identification number" : `Tax number in country ${i}`, "text", 76, 10 + i * 3, { max: 20, upper: true, req: true, when: given });
    put(`id${i}_type`, i === 1 ? "Identification type" : `Identification type in country ${i}`, "tin_type", 76, 11 + i * 3, { max: 2, req: true, when: given });
  }
  put("srce_wealt", "Source of wealth", "wealth", 76, 24, { max: 3, req: true });
  put("inc_slab", "Gross annual income", "income", 76, 26, { max: 5, req: true });
  put("pep_flag", "Politically exposed person?", "pep", 77, 29, { max: 2, req: true, ...(h === "primary" ? { when: PERSON } : {}) });
  put("occ_code", "Occupation for FATCA", "fatca_occupation", 77, 30, { max: 2, req: true });
};
fatca("primary");
fatca("second");
fatca("third");
add("corp_servs", "Services the entity provides (leave empty if none)", "corp_services", { max: 2, when: ENTITY, doc: [85, 28, 25] });
add("net_worth", "Net worth (INR, in lakhs)", "amount", { max: 20, req: true, when: ENTITY, doc: [85, 28, 27] });
add("nw_date", "Net worth as on", "date", { max: 10, req: true, when: ENTITY, doc: [85, 28, 28] });
add("exemp_code", "Exemption code", "exemption", { max: 2, req: true, when: ENTITY, doc: [85, 29, 32] });
add("ffi_drnfe", "FFI or DRNFE?", "ffi", { max: 20, req: true, when: ENTITY, doc: [85, 29, 33] });
const GIIN = [...ENTITY, "ffi_drnfe=FFI|DRNFE"];
add("giin_na", "If there is no GIIN", "giin_na", { max: 3, when: GIIN, doc: [85, 29, 36] });
add("giin_no", "GIIN", "text", { max: 19, upper: true, req: true, when: [...GIIN, "giin_na="], doc: [85, 29, 34] });
add("spr_entity", "Sponsoring entity (if the GIIN is theirs)", "text", { max: 60, when: [...GIIN, "giin_na="], doc: [85, 29, 35] });
add("giin_exemc", "GIIN exemption", "giin_exempt", { max: 2, when: GIIN, doc: [85, 29, 37] });
add("nffe_catg", "NFE category", "nfe", { max: 3, req: true, when: GROUP, doc: [85, 29, 38] });
add("act_nfe_sc", "Active NFE sub category", "active_nfe", { max: 3, req: true, when: [...GROUP, "nffe_catg=A"], doc: [86, 29, 39] });
add("nature_bus", "Nature of business", "text", { max: 30, req: true, when: [...GROUP, "nffe_catg=L|RL|A|P"], doc: [86, 29, 40] });
add("rel_listed", "Related listed company", "text", { max: 70, when: GROUP, doc: [86, 30, 41] });
add("ubo_appl", "Are there ultimate beneficial owners to declare?", "yn", { max: 2, req: true, when: GROUP, doc: [86, 30, 43] });
const LISTED = [...ENTITY, "ubo_appl=N"];
add("ubo_exch", "Exchange where the company is listed", "exchange", { max: 2, req: true, when: LISTED, doc: [86, 33, 74] });
add("ubo_isin", "ISIN of the listed company", "text", { max: 30, upper: true, req: true, when: LISTED, doc: [86, 33, 75] });
add("ubo_rel_li", "Name of the listed company", "text", { max: 70, req: true, when: LISTED, doc: [86, 33, 76] });
add("npo_form", "Give non-profit organization (NPO) details?", "yn", { max: 2, req: true, when: GROUP, doc: [86, 33, 81] });
add("npo_dcl", "Is the entity a non-profit organization?", "yn", { max: 2, req: true, when: [...GROUP, "npo_form=Y"], doc: [87, 33, 82] });
add("npo_rgno", "NPO registration number", "text", { max: 50, req: true, when: [...GROUP, "npo_form=Y", "npo_dcl=Y"], doc: [87, 33, 83] });

stage = "ubo";
const UBO = [...GROUP, "ubo_appl=Y"];
add("ubo_count", "Number of beneficial owners", "one_to_4", { max: 3, req: true, when: UBO, doc: [86, 30, 44] });
for (let i = 1; i <= 4; i++) {
  const shown = [...UBO, atLeast("ubo_count", i, 4)];
  const u = (k, label, type, page, no, o = {}) => add(`ubo_${i}_${k}`, `Owner ${i} ${label}`, type, { ...o, when: [...shown, ...(o.when || [])], doc: [page, no < 52 ? 30 : no < 64 ? 31 : no < 74 ? 32 : 33, no] });
  u("ubo_categ", "category", "ubo_category", 88, 77, { max: 30, req: true });
  u("ubo_smo_de", "SMO designation", "text", 88, 80, { max: 30, req: true, when: [`ubo_${i}_ubo_categ=SMO`] });
  u("ubo_code", "UBO code", "ubo_code", 88, 67, { max: 3, req: true });
  u("ubo_name", "name", "name", 87, 45, { max: 70, upper: true, req: true });
  u("ubo_pan", "PAN", "pan", 87, 46, { max: 10, upper: true });
  u("ubo_tin", "tax number (if no PAN)", "text", 88, 57, { max: 20, upper: true, req: [`ubo_${i}_ubo_pan=`] });
  u("ubo_id_ty", "identification type", "tin_type", 88, 58, { max: 2, req: true });
  u("ubo_nation", "nationality", "fatca_country", 87, 47, { max: 3, req: true });
  u("ubo_ctr", "country of tax residence", "fatca_country", 87, 56, { max: 4, req: true });
  u("ubo_cob", "country of birth", "fatca_country", 88, 59, { max: 30, req: true });
  u("ubo_add_ty", "address type", "address_type", 87, 55, { max: 2, req: true });
  for (const j of [1, 2, 3]) u(`ubo_add${j}`, `address line ${j}`, "text", 87, 47 + j, { max: 50, req: true });
  u("ubo_city", "city", "text", 87, 51, { max: 50, req: true });
  u("ubo_pin", "postal code", "text", 87, 52, { max: 6, req: true });
  u("ubo_state", "state", "fatca_state", 87, 53, { max: 3, req: true });
  u("ubo_cntry", "country", "fatca_country", 87, 54, { max: 4, req: true });
  u("ubo_hol_pc", "holding %", "share", 88, 68, { max: 3 });
  u("ubo_pep_fl", "politically exposed person?", "pep", 88, 78, { max: 2, req: true });
  u("ubo_dob", "date of birth", "date", 88, 60, { max: 10 });
  u("ubo_gender", "gender", "ubo_gender", 88, 61, { max: 1 });
  u("ubo_fr_nam", "father's name", "name", 88, 62, { max: 50, upper: true });
  u("ubo_occ", "occupation", "fatca_occupation", 88, 63, { max: 2 });
  u("ubo_tel", "telephone", "digits", 88, 65, { max: 12 });
  u("ubo_mobile", "mobile", "digits", 88, 66, { max: 12 });
  u("ubo_email", "email", "email", 88, 79, { max: 30 });
}

stage = "nominee";
// Optional for a demat UCC and for JO/AS holding (API p.41); mandatory for the rest.
add("nomination_opt", "Nomination Opt", "yn", { max: 1, req: ["client_type=P", "holding_nature=SI"], doc: [41, 16, 122] });
const NOMINATED = ["nomination_opt=Y"];
add("nomination_authentication", "Nomination authentication", "nominee_auth", { max: 1, req: true, when: NOMINATED, doc: [41, 16, 123] });
add("nominee_soa", "Show nominee names in the statement of account?", "yn", { max: 1, req: true, when: NOMINATED, doc: [44, 21, 175] });
add("nominee_count", "Number of nominees", "one_to_3", { max: 1, req: true, when: NOMINATED, ours: "How many of NSE's three nominee slots are used" });
for (let i = 1; i <= 3; i++) {
  const shown = [...NOMINATED, atLeast("nominee_count", i, 3)];
  const base = 124 + (i - 1) * 17;
  const n = (k, label, type, off, o = {}) => add(`nominee_${i}_${k}`, `Nominee ${i} ${label}`, type, { ...o, when: [...shown, ...(o.when || [])], doc: [41 + i, 15 + i + (off > 4 ? 1 : 0), base + off] });
  const minor = [`nominee_${i}_minor_flag=Y`];
  n("name", "name", "name", 0, { max: 40, upper: true, req: true });
  n("relationship", "relationship", "relation", 1, { max: 2, req: true });
  n("applicable", "percentage (%)", "percent", 2, { max: 3, req: true });
  n("minor_flag", "is a minor?", "yn", 3, { max: 1, req: true });
  n("dob", "date of birth", "date", 4, { max: 10, req: minor });
  n("guardian", "guardian name", "name", 5, { max: 35, upper: true, req: true, when: minor });
  n("guardian_pan", "guardian PAN", "pan", 6, { max: 10, upper: true, req: true, when: minor });
  n("identity_type", "ID type", "nominee_id", 7, { max: 1 });
  n("identity_number", "ID number", "text", 8, { max: 30, upper: true, req: true, when: [`nominee_${i}_identity_type!=`] });
  n("email", "email", "email", 9, { max: 120 });
  n("mobile", "mobile", "digits", 10, { max: 15 });
  for (const j of [1, 2, 3]) n(`address${j}`, `address line ${j}`, "text", 10 + j, { max: 40 });
  n("city", "city", "text", 14, { max: 35, upper: true });
  n("pin", "pincode", "text", 15, { max: 15 });
  n("country", "country", "name", 16, { max: 35, upper: true });
}

const STAGES = [
  ["type", "Investor type"], ["personal", "Personal / entity details"], ["holders", "Guardian and other holders"], ["contact", "Contact and address"], ["demat", "Demat account"],
  ["bank", "Bank accounts"], ["fatca", "FATCA and CRS"], ["ubo", "Beneficial owners"], ["nominee", "Nominees"],
].map(([key, title]) => ({ key, title }));

// ── Reading a form ────────────────────────────────────────────────────────────────────────
/** The form plus what its tax status implies, for the conditions. */
const facts = (form) => {
  const t = s(form?.tax_status);
  return { ...form, kind: kindOf(t), nri: NRI.includes(t) ? "Y" : "N", non_resident: NON_RESIDENT.includes(t) ? "Y" : "N" };
};
const holds = (conditions, x) =>
  conditions.every((c) => {
    const [, key, op, values] = /^(\w+)(!?=)(.*)$/.exec(c);
    return values.split("|").includes(s(x[key])) === (op === "=");
  });
const isShown = (field, x) => holds(field.when || [], x);
const isRequired = (field, x) => (Array.isArray(field.req) ? holds(field.req, x) : Boolean(field.req));

/** Only the answers that are asked for this investor, cleaned. A hidden field's old answer is dropped. */
function cleanForm(form) {
  let out = Object.fromEntries(fields.map((f) => [f.key, f.upper || ["pan", "ifsc"].includes(f.type) ? s(form?.[f.key]).toUpperCase() : s(form?.[f.key])]).filter(([, v]) => v));
  // Dropping one answer can hide another that depends on it.
  for (let n = -1; n !== Object.keys(out).length; ) {
    n = Object.keys(out).length;
    const x = facts(out);
    out = Object.fromEntries(fields.filter((f) => out[f.key] && isShown(f, x)).map((f) => [f.key, out[f.key]]));
  }
  return out;
}

const today = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
const realDay = (v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const under18 = (dob) => dob > `${today().slice(0, 4) - 18}${today().slice(4)}`;

/** Who must agree, and whose PAN FATCA goes under. For a minor that is the guardian. */
const people = (form) => {
  const x = facts(form);
  const first = x.kind === "minor" ? "guardian" : "primary_holder";
  const list = [{ id: "primary", pre: first, email: s(form.email) }];
  for (const h of ["second", "third"]) if (holds(HOLDERS[h].when, x)) list.push({ id: h, pre: `${h}_holder`, email: s(form[`${h}_holder_email`]) });
  return list.map((p) => ({
    ...p,
    name: ["first", "middle", "last"].map((n) => s(form[`${p.pre}_${n}_name`])).filter(Boolean).join(" "),
    dob: s(form[p.pre === "primary_holder" ? "primary_holder_dob_incorporation" : `${p.pre}_dob`]),
    pan: s(form[`${p.pre}_pan`]),
    pekrn: s(form[p.pre === "guardian" ? "guardian_exempt_ref_no" : `${p.pre}_kra_exempt_ref_no`]),
  }));
};

/** { key: message }; empty when NSE can be sent this form. */
function formErrors(raw) {
  const form = cleanForm(raw);
  const x = facts(form);
  const errors = {};
  for (const f of fields) {
    if (!isShown(f, x)) continue;
    const v = s(form[f.key]);
    if (!v) {
      if (isRequired(f, x)) errors[f.key] = `${f.label} is required`;
      continue;
    }
    if (v.length > f.max) errors[f.key] = `${f.max} characters at most`;
    else if (f.len && v.length !== f.len) errors[f.key] = `Must be ${f.len} characters`;
    else if (f.list && !LISTS[f.list].some((o) => o.value === v)) errors[f.key] = "Select an option from the list";
    else if (f.type && FORMAT[f.type] && !FORMAT[f.type][0].test(v)) errors[f.key] = FORMAT[f.type][1];
    else if (f.type === "date" && !realDay(v)) errors[f.key] = "This date does not exist";
    else if (f.type === "date" && (f.future ? v < today() : v > today())) errors[f.key] = f.future ? "This date has passed" : "This date is in the future";
  }
  const say = (key, message) => (errors[key] ||= message);

  const dob = form.primary_holder_dob_incorporation;
  if (x.kind === "minor" && dob && !under18(dob)) say("primary_holder_dob_incorporation", "This tax status is for an investor under 18");
  if (x.kind === "individual" && dob && under18(dob)) say("primary_holder_dob_incorporation", "An investor under 18 needs the minor tax status and a guardian");
  for (const k of ["guardian_dob", "second_holder_dob", "third_holder_dob"]) if (form[k] && under18(form[k])) say(k, "Must be 18 or older");

  // The 4th letter of a PAN says who holds it: P a person, H an HUF.
  const letter = (key, want, who) => form[key] && form[key][3] !== want && say(key, `This is not ${who} PAN`);
  if (PERSON_KINDS.includes(x.kind)) letter("primary_holder_pan", "P", "a person's");
  if (x.kind === "huf") letter("primary_holder_pan", "H", "an HUF's");
  for (const k of ["second_holder_pan", "third_holder_pan", "guardian_pan"]) letter(k, "P", "a person's");
  const seen = {};
  for (const k of ["primary_holder_pan", "guardian_pan", "second_holder_pan", "third_holder_pan"]) {
    if (form[k] && seen[form[k]]) say(k, "Two holders cannot have the same PAN");
    if (form[k]) seen[form[k]] = true;
  }

  if (Number(form.default_bank) > Number(form.bank_count)) say("default_bank", "Choose one of the banks you entered");
  const accounts = new Set();
  for (let i = 1; i <= 5; i++) {
    const key = form[`account_no_${i}`] && `${form[`account_no_${i}`]}@${form[`ifsc_code_${i}`]}`;
    if (key && accounts.has(key)) say(`account_no_${i}`, "This account is already entered above");
    accounts.add(key);
  }

  if (form.nomination_opt === "Y" && form.nominee_count) {
    const count = Number(form.nominee_count);
    const total = [1, 2, 3].reduce((sum, i) => sum + (Number(form[`nominee_${i}_applicable`]) || 0), 0);
    if (total !== 100) say(`nominee_${count}_applicable`, `All shares together must be 100%. Now ${total}%.`);
    for (let i = 1; i <= count; i++) {
      const id = form[`nominee_${i}_identity_number`];
      const type = form[`nominee_${i}_identity_type`];
      if (id && type === "1" && !FORMAT.pan[0].test(id)) say(`nominee_${i}_identity_number`, FORMAT.pan[1]);
      if (id && type === "2" && !/^\d{4}$/.test(id)) say(`nominee_${i}_identity_number`, "Enter only the last 4 digits");
      const born = form[`nominee_${i}_dob`];
      if (born && under18(born) !== (form[`nominee_${i}_minor_flag`] === "Y")) say(`nominee_${i}_minor_flag`, "This does not match the date of birth");
    }
  }
  if (x.kind && !fatcaTax(form.tax_status)) say("tax_status", "The exchange's FATCA table has no code for this tax status yet. Please contact support.");
  return errors;
}
const PERSON_KINDS = ["individual", "minor"];

/** The files this application can carry, and which ones it cannot go without. */
function documentsFor(form) {
  const x = facts(form);
  const paper = form.paperless_flag === "P";
  const out = [{ type: "aof", label: "Signed account opening form", required: paper }];
  if (["huf", "entity"].includes(x.kind)) out.push({ type: "fatca_image", label: "Signed FATCA declaration", required: paper });
  const poa = ["email_declaration_flag", "mobile_declaration_flag", "second_holder_email_declaration", "second_holder_mobile_declaration", "third_holder_email_declaration", "third_holder_mobile_declaration"].some((k) => form[k] === "PO");
  if (poa) out.push({ type: "poa", label: "Power of attorney", required: false });
  for (let i = 1; i <= Number(form.bank_count || 0); i++) out.push({ type: `cheque_${i}`, label: `Cancelled cheque of bank ${i}`, required: false });
  return paper ? out : out.filter((d) => d.type !== "aof");
}

/** What the website draws the form from. */
const schema = () => ({
  stages: STAGES,
  lists: LISTS,
  formats: Object.fromEntries(Object.entries(FORMAT).map(([k, [re, message]]) => [k, { pattern: re.source, message }])),
  kinds: Object.fromEntries(Object.keys(TAX_STATUS).map((t) => [t, (({ kind, nri, non_resident }) => ({ kind, nri, non_resident }))(facts({ tax_status: t }))])),
  fields: fields.map(({ doc, ours, ...f }) => f),
});

module.exports = { fields, LISTS, STAGES, FATCA_OCC_TYPE, schema, facts, holds, isShown, isRequired, cleanForm, formErrors, people, documentsFor, fatcaTax, kindOf };
