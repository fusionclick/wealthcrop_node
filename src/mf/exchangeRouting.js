const axios = require("axios");
const { configData } = require("../config");

/**
 * Client 2027-01-01 — Admin → Settings → Exchange Routing, read by the order path. Same shape as
 * platformLimits.js (Laravel owns it, short TTL, last good value kept).
 *
 *   primary / fallback  which exchange a new PURCHASE goes to first, and which takes it when the
 *                       first one certainly never placed it.
 *   bse / nse           whether that exchange may take new purchases. NSE off also stops NSE as the
 *                       backup for redemptions and SIPs; those, and switches, always start at BSE,
 *                       where the units are, so no setting can block an investor's exit.
 *
 * Until Laravel has answered once: BSE first, NSE as the backup, as the platform always ran.
 */
const url = () => String(configData.investorUrl || "").replace(/\/investor-data\/?$/, "/exchange-routing");
const TTL_MS = 60 * 1000;
const DEFAULTS = Object.freeze({ primary: "bse", fallback: "nse", bse: true, nse: true });

let cache = { at: 0, routing: DEFAULTS };
let inFlight = null;

/** Anything but a complete, known answer is not a setting: use the defaults. */
function normalise(raw) {
  const ok = ["bse", "nse"].includes(raw?.primary) && ["bse", "nse", "none"].includes(raw?.fallback) && typeof raw.bse === "boolean" && typeof raw.nse === "boolean";
  return ok ? { primary: raw.primary, fallback: raw.fallback, bse: raw.bse, nse: raw.nse } : DEFAULTS;
}

async function getRouting() {
  if (Date.now() - cache.at < TTL_MS) return cache.routing;
  inFlight ??= axios
    .get(url(), { timeout: 8000 })
    .then((res) => normalise(res?.data?.data))
    .catch((err) => {
      console.warn("[mf] exchange routing unavailable, keeping current:", err.message);
      return cache.routing;
    })
    .then((routing) => (cache = { at: Date.now(), routing }).routing)
    .finally(() => (inFlight = null));
  return inFlight;
}

/** The exchanges a new purchase may use, in order. */
const purchaseVenues = (r) => [...new Set([r.primary, r.fallback])].filter((v) => r[v] === true);
/** May NSE back up BSE for a redemption or a SIP? */
const nseBackup = (r) => r.nse && [r.primary, r.fallback].includes("nse");

module.exports = { getRouting, purchaseVenues, nseBackup, normalise, DEFAULTS, _set: (routing) => (cache = { at: routing ? Date.now() : 0, routing: routing || DEFAULTS }) };
