// Writes the field tables of docs/NSE_ONBOARDING_REQUIREMENTS.md from the field list the form itself runs on.
//   node scripts/nse-requirements.js ../docs/NSE_ONBOARDING_REQUIREMENTS.md [folder with browser-run *-sent.json]
// Only the part below the marker is replaced; everything above it is written by hand.
const fs = require("fs");
const path = require("path");
const { fields, LISTS, STAGES } = require("../src/mf/nseApplicationForm");
const { UCC_KEYS, FATCA_KEYS } = require("../src/mf/nseOrders");
const { COMMON_KEYS, UBO_KEYS } = require("../src/mf/nseApplication");

const MARK = "<!-- generated: do not edit below -->";
const [file, runs] = process.argv.slice(2);

// Which request keys carried a real value in the browser runs.
const sent = new Set();
for (const f of runs ? fs.readdirSync(runs).filter((n) => n.endsWith("-sent.json")) : []) {
  for (const [, body] of JSON.parse(fs.readFileSync(path.join(runs, f), "utf8"))) {
    for (const row of body.reg_details || []) {
      for (const [k, v] of Object.entries(row)) if (v && !Array.isArray(v)) sent.add(k);
      for (const u of row.ubo_details || []) for (const [k, v] of Object.entries(u)) if (v) sent.add(k);
    }
  }
}

const apiKey = (k) => k.replace(/^(primary|second|third)_fatca_/, "").replace(/^ubo_\d_(?=ubo_)/, "");
const values = (f) => {
  if (!f.list) return f.type === "date" ? "date (sent as DD/MM/YYYY)" : f.type;
  const all = LISTS[f.list];
  return all.length > 12 ? `${all.length} codes (\`LISTS.${f.list}\`)` : all.map((o) => o.value).join(", ");
};
const endpoint = (f) => {
  if (f.ours) return "(our question)";
  if (f.stage === "ubo") return "FATCA_COMMON.ubo_details";
  if (f.stage !== "fatca") return "CLIENTCOMMON183";
  return f.key.startsWith("primary_") ? "FATCA / FATCA_COMMON" : f.key.includes("_fatca_") ? "FATCA" : "FATCA_COMMON";
};
const when = (f) => (f.when || []).map((w) => w.replace(/\|/g, " or ").replace("!=", " is not ").replace("=", " is ")).join("; ");
const need = (f) => {
  if (!f.req) return "Optional";
  if (typeof f.req === "object") return `Required when ${when({ when: f.req })}`;
  return (f.when || []).length ? "Required when asked" : "Mandatory";
};
const cell = (v) => String(v).replace(/\|/g, "\\|");

// The UBO blocks repeat five times with the same rules: show the first.
const shown = fields.filter((f) => !/^ubo_[2-5]_/.test(f.key));
const out = [MARK, "", `Generated from ${fields.length} form fields; the ${fields.length - shown.length} fields of beneficial owners 2 to 5 repeat owner 1 and are not listed again.`, ""];
for (const stage of STAGES) {
  const rows = shown.filter((f) => f.stage === stage.key);
  out.push(`### ${stage.title} (${rows.length})`, "", "| Field on screen | Key (form, database, API) | Endpoint | API p. | Web p. | Web no. | Values | Max | Need | Asked when | Tests |", "|---|---|---|---|---|---|---|---|---|---|---|");
  for (const f of rows) {
    const [api = "", web = "", no = ""] = f.doc || [];
    const key = `\`${f.key}\`${apiKey(f.key) === f.key ? "" : ` → \`${apiKey(f.key)}\``}`;
    const tests = f.ours ? "-" : [f.req ? "U" : "K", sent.has(apiKey(f.key)) ? "B" : ""].filter(Boolean).join(" ");
    out.push(`| ${[f.label, key, endpoint(f), api ?? "", web ?? "", no ?? "", values(f), f.len ? `${f.len} exact` : f.max || "", need(f), when(f) || "always", tests].map(cell).join(" | ")} |`);
  }
  out.push("");
}
const asked = new Set(fields.map((f) => apiKey(f.key)));
const filled = (keys) => keys.filter((k) => !asked.has(k)).map((k) => `\`${k}\``).join(", ");
out.push("### Keys we fill ourselves", "", `- CLIENTCOMMON183 (${UCC_KEYS.length} keys): ${filled(UCC_KEYS)}`, `- FATCA (${FATCA_KEYS.length} keys): ${filled(FATCA_KEYS)}`, `- FATCA_COMMON (${COMMON_KEYS.length} keys + ${UBO_KEYS.length} per owner): ${filled(COMMON_KEYS)}; per owner: ${filled(UBO_KEYS)}`, "");

const head = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(MARK)[0] : "";
fs.writeFileSync(file, head + out.join("\n"));
console.log(`${shown.length} rows, ${sent.size} keys seen in browser runs`);
