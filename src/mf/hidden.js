const axios = require("axios");
const { configData } = require("../config");
const { planOf } = require("./scheme");

// Laravel owns the blocklist (admin panel -> Fund Catalogue); Node has no database of its
// own, so it reads the list over the same host it already uses for investor-data.
const url = () => String(configData.investorUrl || "").replace(/\/investor-data\/?$/, "/hidden-schemes");

const TTL_MS = 5 * 60 * 1000;
let cache = { at: 0, codes: new Set(), isins: new Set(), hideDirect: false };
let inFlight = null;

const upper = (v) => String(v || "").trim().toUpperCase();

async function load() {
  const res = await axios.get(url(), { timeout: 8000 });
  const data = res?.data?.data || {};
  return {
    at: Date.now(),
    codes: new Set((data.codes || []).map(upper).filter(Boolean)),
    isins: new Set((data.isins || []).map(upper).filter(Boolean)),
    // Client 2026-10-09 — Admin → Fund Catalogue "Hide all Direct plans". Strictly `true`: an
    // older Laravel that does not send the key leaves Direct plans as they were.
    hideDirect: data.hide_direct_plans === true,
  };
}

/**
 * ponytail: fail-open. Laravel down par poora catalogue chhupa dena us se kahin bura hai
 * jo ye rok raha hai — investor ko khali fund list milti. Purani cache rakh li jaati hai.
 */
async function getHidden() {
  if (Date.now() - cache.at < TTL_MS) return cache;
  if (!inFlight) {
    inFlight = load()
      .then((fresh) => {
        cache = fresh;
        return cache;
      })
      .catch((err) => {
        console.warn("[mf] hidden-scheme list unavailable:", err.message);
        cache = { ...cache, at: Date.now() };
        return cache;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

// With the Direct switch on, a row is Direct by the catalogue's own rule: mapScheme's `plan`
// when the row has been mapped, planOf (scheme_plan + name) when it has not. A bare code (the
// order path) reads as Regular here — checkSuitability already refuses every Direct buy.
const isHidden = (hidden, item = {}) =>
  hidden.codes.has(upper(item.scheme_bse_code)) ||
  hidden.isins.has(upper(item.scheme_isin)) ||
  (hidden.hideDirect === true && (item.plan || planOf(item)) === "Direct");

function resetHiddenCache(seed = null) {
  cache = seed
    ? { at: Date.now(), codes: new Set(seed.codes || []), isins: new Set(seed.isins || []), hideDirect: seed.hideDirect === true }
    : { at: 0, codes: new Set(), isins: new Set(), hideDirect: false };
}

module.exports = { getHidden, isHidden, resetHiddenCache };
