const axios = require("axios");
const { configData } = require("../config");
const { schemeTransactions, mapScheme } = require("./scheme");

/**
 * Audit #11 — "Invest in this basket": one lump sum, split by the basket's own weights, placed
 * as one purchase per fund through the same /purchaseNewOrder gates as any single order.
 *
 * The split is computed here from the weights Laravel stores, never taken from the browser —
 * the same rule SpreadController follows: a page that can name its own per-fund amounts can
 * send legs that add up to more than the investor agreed to.
 */

/**
 * Split `total` rupees by `weights`, exactly to the paisa. Largest remainder, like
 * utils/spread.js and SpreadController::splitByPercent: rounding each share on its own loses
 * or invents money. Weights are normalised by their own sum (Laravel accepts 100 ± 0.01).
 */
function splitByWeight(total, weights = []) {
  const paise = Math.round(Number(total) * 100);
  const sum = weights.reduce((s, w) => s + (Number(w) || 0), 0);
  if (!weights.length || !(paise > 0) || !(sum > 0)) return weights.map(() => 0);

  const exact = weights.map((w) => (paise * (Number(w) || 0)) / sum);
  const out = exact.map(Math.floor);
  let left = paise - out.reduce((a, b) => a + b, 0);
  const order = exact.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; left > 0 && k < order.length; k += 1, left -= 1) out[order[k].i] += 1;
  return out.map((p) => p / 100);
}

/**
 * The basket as Laravel holds it, for the caller only: { name, legs: [{code, name, asset_type,
 * weight}] }. null when it is not theirs, does not exist, or Laravel cannot be reached — a
 * checkout must never run against a basket it could not read.
 */
async function basketPlan(req, id) {
  const base = String(configData.investorUrl || "").replace(/\/investor-data\/?$/, "");
  try {
    const res = await axios.get(`${base}/baskets/${encodeURIComponent(id)}/checkout`, {
      timeout: 15000,
      headers: {
        authorization: req.headers?.authorization,
        "user-agent": req.headers?.["user-agent"] || "",
        accept: "application/json",
      },
    });
    const data = res?.data?.data;
    return data && Array.isArray(data.legs) ? data : null;
  } catch (err) {
    console.warn("[basket] plan unavailable:", err.response?.status || err.message);
    return null;
  }
}

/**
 * Client 2026-10-09 — "require explicit user OTP authorization for order placement". Laravel
 * issued the code to the investor's email; this spends it (single use). false for a wrong,
 * expired or spent code, and false when Laravel cannot be reached — no OTP check, no orders.
 */
async function consumeOrderOtp(req, otp) {
  if (!/^\d{6}$/.test(String(otp || ""))) return false;
  const base = String(configData.investorUrl || "").replace(/\/investor-data\/?$/, "");
  try {
    const res = await axios.post(
      `${base}/orders/otp/consume`,
      { otp: String(otp) },
      { timeout: 15000, headers: { authorization: req.headers?.authorization, accept: "application/json" } }
    );
    return res?.data?.status === true;
  } catch (err) {
    console.warn("[basket] otp not accepted:", err.response?.status || err.message);
    return false;
  }
}

/**
 * Client 2026-12-08 — what one basket fund accepts: the checkout preview shows it, and
 * basketSip refuses up front on it. `sip.m` / `sip.q` is null when BSE offers no monthly /
 * quarterly SIP; `days` empty means BSE published no date list for it (any 1-28 goes).
 * The house floors never lower the scheme's own minimums.
 */
function legRules(scheme, house = {}) {
  const t = schemeTransactions(scheme || {});
  const m = mapScheme(scheme || {});
  const sipFreq = (f) => {
    const row = (t.sip?.frequencies || []).find(
      (r) => String(r.frequency || "").trim().toLowerCase().startsWith(f) && r.registrationAllowed !== false
    );
    if (!row) return null;
    return {
      min: Math.max(Number(row.minAmount ?? t.sip.minAmount) || 0, Number(house.minSip) || 0),
      days: (row.dates || []).filter((d) => d >= 1 && d <= 28),
      maxInstallments: Number(row.maxInstallments) || 9999,
    };
  };
  return {
    minLumpsum: Math.max(Number(m.minLumpsum) || 0, Number(house.minLumpsum) || 0),
    sip: { allowed: t.sip?.allowed === true, m: sipFreq("m"), q: sipFreq("q") },
    category: m.subType || m.category || null,
    payout: m.payout || null,
    risk: m.risk || null,
  };
}

/** Why one leg of a basket SIP cannot be registered as asked, or null. */
function sipLegRefusal(rules, { amount, freq, day }) {
  if (!rules.sip.allowed) return "This scheme does not accept SIPs.";
  const f = rules.sip[freq];
  if (!f) return `This scheme has no ${freq === "q" ? "quarterly" : "monthly"} SIP.`;
  if (f.min && amount < f.min) return `Minimum SIP is ₹${f.min}`;
  if (f.days.length && !f.days.includes(day)) return `This scheme does not take SIPs on day ${day}. It accepts: ${f.days.join(", ")}.`;
  return null;
}

module.exports = { splitByWeight, basketPlan, consumeOrderOtp, legRules, sipLegRefusal };
