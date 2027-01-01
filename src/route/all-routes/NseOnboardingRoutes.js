// The full NSE account application. The website reads the field list here; everything else is
// Laravel only (service secret), because Laravel owns the investor, the files and the status.
const router = require("express").Router();
const { requireService, requireInvestor } = require("../../middleware/requireInvestor");
const controller = require("../../controllers/StarMFController");
const nse = require("../../mf/nseOrders");
const form = require("../../mf/nseApplicationForm");
const app = require("../../mf/nseApplication");

const SCHEMA = { ...form.schema(), amcs: Object.entries(nse.EKYC_AMCS).map(([value, label]) => ({ value, label })) };
router.get("/nse/onboarding/schema", (_req, res) => res.set("Cache-Control", "public, max-age=300").json(SCHEMA));

// The investor's own saved details as a first form, so nothing is typed twice. Sends NSE nothing.
router.get("/nse/onboarding/seed", requireInvestor, (req, res) => res.set("Cache-Control", "no-store").json({ form: app.seedForm(req.investor) }));

/** What this form needs, without asking NSE anything. */
const check = ({ form: raw, uploaded = [] }) => {
  const clean = form.cleanForm(raw);
  return {
    form: clean,
    errors: form.formErrors(clean),
    people: form.people(clean).map(({ id, name, email, pan }) => ({ id, name, email, pan })),
    documents: form.documentsFor(clean),
    steps: app.stepsFor(clean, uploaded),
    // Answers that may still change once the client exists at NSE: FATCA is sent after it.
    fatca_keys: form.fields.filter((f) => ["fatca", "ubo"].includes(f.stage)).map((f) => f.key),
  };
};
// Each answers with NSE's own word. `step` never throws: it reports done, failed or unknown.
const OPS = {
  step: (b) => app.runStep(String(b.step), b),
  reconcile: (b) => app.reconcile(b).then((nseSays) => ({ nse: nseSays })),
  kyc: (b) => app.kycReport(b.form).then((holders) => ({ holders })),
  ekyc: (b) => app.freshKyc(b.form, b.holder, b.amc).then((link) => ({ link })),
  resend: (b) => app.resend(b.code).then(() => ({})),
  bank: (b) => app.changeBank(b.code, b.action, b.bank).then((remark) => ({ remark })),
  modify: (b) => app.modifyClient(b.form, b.code).then((remark) => ({ remark })),
};

router.post("/internal/nse/onboarding/:op", requireService, async (req, res) => {
  const body = req.body || {};
  if (req.params.op === "check") return res.json({ status: "success", data: check(body) });
  const op = Object.hasOwn(OPS, req.params.op) && OPS[req.params.op];
  if (!op) return res.status(404).json({ status: "error", message: "Unknown action." });
  if (!controller.nseAccounts()) return res.status(503).json({ status: "error", sent: false, message: "Account opening is not available right now." });
  try {
    return res.json({ status: "success", data: await op(body) });
  } catch (e) {
    console.error(`[nse] onboarding ${req.params.op}:`, app.maskPan(e.message));
    // `sent`: may NSE have acted although this failed?
    return res.status(502).json({ status: "error", sent: nse.lostReply(e), message: app.maskPan(nse.neutral(e.message)) });
  }
});

module.exports = router;
