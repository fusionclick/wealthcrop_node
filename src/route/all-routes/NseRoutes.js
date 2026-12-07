// QA B3 — what an investor must have on NSE before an order or SIP can fall back there:
// their UCC (same client code as BSE) and, for SIPs, an NSE auto-debit mandate. Each returns
// the NSE link the investor opens to approve it. Behind the same live-exchange gate as every
// other exchange write: NSE has no test server, so nothing here runs until that gate opens.
const router = require("express").Router();
const { requireInvestor, requireMatchingUcc, requireLiveBse } = require("../../middleware/requireInvestor");
const nse = require("../../mf/nseOrders");
const { recordMandate, storedMandates } = require("../../mf/mandate");
const { investorMobile } = require("../../mf/order");

const auth = [requireLiveBse, requireInvestor, requireMatchingUcc];
const fail = (res, e) => res.status(502).json({ status: "error", exchange: "NSE", message: e.message });
const bankOf = (inv) => (inv?.bank_accounts || [])[0] || {};

/** addUcc's input shape, from the investor record Laravel already holds. */
function uccInput(inv, ucc) {
  const p = inv?.profile || {};
  const [first = "", ...rest] = String(inv?.name || p.fname || "").trim().split(/\s+/);
  const b = bankOf(inv);
  return {
    client_code: ucc,
    first_name: first,
    middle_name: rest.length > 1 ? rest.slice(0, -1).join(" ") : "",
    last_name: rest.length ? rest[rest.length - 1] : "",
    dob: p.dob,
    gender: p.gender,
    occupation: p.occupation,
    pan: p.pan_number,
    mobile: investorMobile(inv) || "",
    email: inv?.email,
    dp_id: inv?.kyc?.dp_id,
    client_id: inv?.kyc?.client_id,
    address: { line1: p.address_line1, line2: p.address_line2, city: p.city, state: p.state, pincode: p.pincode },
    bank: { acc_no: b.account_number, ifsc: b.ifsc_code },
  };
}

router.post("/ucc", ...auth, async (req, res) => {
  try {
    const u = uccInput(req.investor, req.ucc);
    if (!/^[A-Z]{5}\d{4}[A-Z]$/i.test(String(u.pan || "")) || !u.bank.acc_no || !u.bank.ifsc) {
      return res.status(400).json({ status: "error", message: "PAN and a bank account are needed to register on NSE." });
    }
    const reg = await nse.registerUcc(u);
    const link = await nse.authLink({ productType: "CL_ACT", productRefId: req.ucc }).catch(() => "");
    return res.json({ status: "success", exchange: "NSE", data: { reg_id: reg.reg_id, approval_link: link } });
  } catch (e) {
    return fail(res, e);
  }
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
module.exports.uccInput = uccInput;
