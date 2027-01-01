// Made-up investors, one per account type NSE names. No real person's details.
const { LISTS, fields, isShown, isRequired, facts } = require("../../src/mf/nseApplicationForm");

const SAMPLE = { name: "ASHA", date: "1985-04-11", email: "asha@example.org", mobile: "9876543210", pin: "411001", ifsc: "HDFC0000001", digits: "123456789", amount: "25", percent: "100", share: "25", text: "SAMPLE" };
const PANS = { primary_holder_pan: "ABCPE1234F", second_holder_pan: "BBCPE1234F", third_holder_pan: "CBCPE1234F", guardian_pan: "DBCPE1234F" };

/** Answers every required question the given answers open up. */
function fill(given) {
  const form = { ...given };
  for (let changed = true; changed; ) {
    changed = false;
    const x = facts(form);
    for (const f of fields) {
      if (form[f.key] !== undefined || !isShown(f, x) || !isRequired(f, x)) continue;
      const sample = PANS[f.key] || (f.type === "pan" ? "EBCPE1234F" : f.list === "yn" ? "N" : f.future ? "2099-01-01" : f.list ? LISTS[f.list][0].value : SAMPLE[f.type] || "SAMPLE");
      form[f.key] = f.len && sample.length !== f.len ? "1234567890123456".slice(0, f.len) : sample.slice(0, f.max);
      changed = true;
      break; // one answer can open or close the next question
    }
  }
  return form;
}

const base = { tax_status: "01", holding_nature: "SI", client_type: "P", paperless_flag: "Z", bank_count: "1", default_bank: "1", email_declaration_flag: "SE", mobile_declaration_flag: "SE", nomination_opt: "N", primary_holder_pan_exempt: "N", primary_holder_first_name: "ASHA", primary_holder_last_name: "RAO" };
const make = (more = {}) => fill({ ...base, ...more });
const nominee = (i, more = {}) => Object.fromEntries(Object.entries({ name: `NOMINEE ${"ABC"[i - 1]}`, relationship: LISTS.relation[0].value, applicable: "100", minor_flag: "N", ...more }).map(([k, v]) => [`nominee_${i}_${k}`, v]));

module.exports = { make, nominee, PANS };
