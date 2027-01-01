// QA B3 — the NSE auto-debit mandate an investor needs before a SIP can fall back there. It
// returns the NSE link the investor opens to approve it. (Their NSE account is opened by
// add_ucc, together with the BSE one.) Behind the same live-exchange gate as every
// other exchange write: NSE has no test server, so nothing here runs until that gate opens.
const router = require("express").Router();
const { requireInvestor, requireMatchingUcc, requireLiveBse } = require("../../middleware/requireInvestor");
const nse = require("../../mf/nseOrders");
const controller = require("../../controllers/StarMFController");
const { recordMandate, storedMandates } = require("../../mf/mandate");

const auth = [requireLiveBse, requireInvestor, requireMatchingUcc];
const fail = (res, e) => res.status(502).json({ status: "error", exchange: "NSE", message: nse.neutral(e.message) });
const bankOf = (inv) => (inv?.bank_accounts || [])[0] || {};

// The KYC page asks this before the bank step. The PAN is the investor's stored one, never the body's.
router.post("/kyc-check", requireInvestor, async (req, res) => {
  if (!controller.nseAccounts()) return res.json({ status: "unknown", message: "", link: "" });
  const kyc = await nse.panKyc(nse.uccInput(req.investor, ""));
  return res.json({ ...kyc, message: nse.neutral(kyc.message) });
});

router.post("/mandate", ...auth, async (req, res) => {
  const amount = Number(req.body?.data?.amount);
  if (!(amount > 0)) return res.status(400).json({ status: "error", message: "Mandate amount is required." });
  try {
    const start = new Date();
    const end = new Date(start.getTime());
    end.setFullYear(end.getFullYear() + 30);
    const iso = (d) => d.toISOString().slice(0, 10);
    const { mandateId } = await nse.registerMandate({ ucc: req.ucc, amount, bank: bankOf(req.investor), startDate: iso(start), endDate: iso(end) });
    const link = await nse.authLink({ productType: "MANDATE_AUTH", productRefId: mandateId }).catch(() => "");
    await recordMandate(req, { exch_mandate_id: mandateId, mode: "nse_enach", status: "pending", amount, approval_link: link || null });
    return res.json({ status: "success", exchange: "NSE", data: { mandate_id: mandateId, approval_link: link } });
  } catch (e) {
    return fail(res, e);
  }
});

// NSE's word on each of the investor's NSE mandates, written back so the SIP fallback and
// the mandates page agree. Read-only on NSE.
router.post("/mandate/status", requireInvestor, requireMatchingUcc, async (req, res) => {
  try {
    const mine = (await storedMandates(req)).filter((m) => m.mode === "nse_enach" && m.exch_mandate_id);
    const out = [];
    for (const m of mine) {
      const [row] = await nse.mandateStatus({ ucc: req.ucc, mandateId: m.exch_mandate_id });
      const s = String(row?.status || "").toUpperCase();
      const status = /APPROV/.test(s) ? "approved" : /REJECT|FAIL/.test(s) ? "rejected" : /CANCEL/.test(s) ? "cancelled" : "pending";
      if (status !== m.status) await recordMandate(req, { exch_mandate_id: m.exch_mandate_id, mode: m.mode, status, amount: m.amount });
      out.push({ mandate_id: m.exch_mandate_id, status, nse_status: s || null });
    }
    return res.json({ status: "success", exchange: "NSE", data: out });
  } catch (e) {
    return fail(res, e);
  }
});

module.exports = router;
