const axios = require("axios");
const { configData } = require("../config");
const { planOf } = require("./scheme");

// Laravel owns the blocklist (admin panel -> Fund Catalogue); Node has no database of its
// own, so it reads the list over the same host it already uses for investor-data.
const url = () => String(configData.investorUrl || "").replace(/\/investor-data\/?$/, "/hidden-schemes");

const TTL_MS = 5 * 60 * 1000;
// QA I30 — Regular only unless the admin chose otherwise, including before Laravel has answered.
const VISIBILITY = ["regular", "direct", "both"];
let cache = { at: 0, codes: new Set(), isins: new Set(), visibility: "regular" };
let inFlight = null;

const upper = (v) => String(v || "").trim().toUpperCase();

async function load() {
  const res = await axios.get(url(), { timeout: 8000 });
  const data = res?.data?.data || {};
  return {
    at: Date.now(),
    codes: new Set((data.codes || []).map(upper).filter(Boolean)),
    isins: new Set((data.isins || []).map(upper).filter(Boolean)),
    // QA B5 — Admin → Fund Catalogue plan control. A Laravel from before it sends only the old
    // switch: explicitly off means both plans; anything else is Regular only (I30).
    visibility: VISIBILITY.includes(data.plan_visibility) ? data.plan_visibility : data.hide_direct_plans === false ? "both" : "regular",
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

// A row's plan is the catalogue's own rule: mapScheme's `plan` when the row has been mapped,
// planOf (scheme_plan + name) when it has not. A bare code (the order path) is not judged by
// plan at all — checkSuitability already refuses every Direct buy there.
const isHidden = (hidden, item = {}) => {
  if (hidden.codes.has(upper(item.scheme_bse_code)) || hidden.isins.has(upper(item.scheme_isin))) return true;
  const show = hidden.visibility || "regular";
  if (show === "both" || !(item.plan || item.scheme_plan || item.scheme_name || item.name)) return false;
  const direct = (item.plan || planOf(item)) === "Direct";
  return show === "regular" ? direct : !direct;
};

function resetHiddenCache(seed = null) {
  cache = seed
    ? { at: Date.now(), codes: new Set(seed.codes || []), isins: new Set(seed.isins || []), visibility: seed.visibility || "both" }
    : { at: 0, codes: new Set(), isins: new Set(), visibility: "regular" };
}

module.exports = { getHidden, isHidden, resetHiddenCache };
