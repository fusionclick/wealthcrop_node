const axios = require("axios");
const { configData } = require("../config");

/**
 * QA 3.4 — the orders Laravel already holds, in the shape orderHistory returns.
 *
 * `bse_orders` is written the moment an order is accepted; BSE's own `order_list` can take
 * a settlement cycle to show the same order, and on a demo UCC it may never. Reading only
 * BSE meant a just-placed order was missing from /user/mutual_fund/orders while
 * /user/order — which reads Laravel directly — had it. Same investor, same minute, two
 * different answers.
 *
 * ── Failure behaviour: fails OPEN ────────────────────────────────────────────────────────
 * BSE is the authority on what actually happened to an order. If Laravel is unreachable we
 * return nothing extra and the caller still renders BSE's list, exactly as it did before
 * this existed. An order history that errors is worse than one that is a few minutes behind.
 */

const url = () => String(configData.investorUrl || "").replace(/\/investor-data\/?$/, "/bse/get-order");

/** BSE's id when there is one; otherwise the same composite orderHistory dedupes on. */
const orderKey = (o) =>
  String(o?.id ?? o?.order_id ?? `${o?.scheme_bse_code || o?.scheme || ""}|${o?.date || o?.order_date || ""}|${o?.amount ?? ""}`);

/** Laravel stores `purchase | redeem | sip`; BSE says `P | R | Purchase | Redemption`. */
const TYPES = { purchase: "Purchase", redeem: "Redemption", redemption: "Redemption", sip: "SIP", switch: "Switch" };
const normaliseType = (v) => TYPES[String(v || "").toLowerCase()] || String(v || "");

/** No orders because Laravel did not answer, which is not the same as having none. */
const unavailable = () => Object.defineProperty([], "unavailable", { value: true });

/** One row per NSE order: a second row for the same order would count its units twice. */
function oneEach(orders) {
  const kept = new Map();
  const nseId = (o) => (o.terminal === "NSE" && o.id != null ? String(o.id) : "");
  for (const o of orders) {
    const id = nseId(o);
    const had = kept.get(id);
    if (id && (!had || (orderState(o.status) === "completed" && orderState(had.status) !== "completed"))) kept.set(id, o);
  }
  return orders.filter((o) => !nseId(o) || kept.get(nseId(o)) === o);
}

async function storedOrders(req) {
  const authorization = req?.headers?.authorization;
  if (!authorization) return [];

  let rows;
  try {
    const res = await axios.get(url(), {
      timeout: 8000,
      headers: {
        authorization,
        // Laravel binds the investor JWT to the caller's User-Agent; forwarding a different
        // one (or none) makes every call here answer 401.
        "user-agent": req.headers?.["user-agent"] || "",
        accept: "application/json",
      },
    });
    rows = res?.data?.data;
  } catch (err) {
    console.warn("[orders] stored orders unavailable:", err.message);
    return unavailable();
  }

  if (!Array.isArray(rows)) return unavailable();

  return oneEach(rows.map((o) => ({
    id: o.bse_order_id ?? null,
    date: o.created_at || null,
    scheme_name: o.scheme_name || "",
    scheme_bse_code: o.scheme_bse_code || "",
    type: normaliseType(o.order_type),
    amount: Number(o.inv_amo || 0),
    units: o.allotted_units == null ? null : Number(o.allotted_units),
    nav: o.allotment_nav == null ? null : Number(o.allotment_nav),
    isin: o.scheme_isin || "",
    folio: o.folio || "",
    status: o.status || "",
    // QA B3 — which exchange holds it; cancel and payment go back to that one.
    terminal: o.terminal || "BSE",
    remarks: "",
    // Tells the UI this row has not been seen in BSE's list yet, so "pending" here means
    // "we have it, BSE has not confirmed" rather than "BSE says pending".
    source: "local",
  })));
}

/**
 * Audit #48/#49 — BSE's word for an order, in our state model:
 *   pending → completed | rejected | cancelled
 * null means the order can still move (PENDING, ACCEPTED, PAID…), so there is nothing final to
 * record and nobody to tell. Cancel is read first: "CANCELLED" also contains no ALLOT, but a
 * status such as "ALLOTMENT CANCELLED" must not read as allotted.
 */
function orderState(bseStatus) {
  const s = String(bseStatus || "").toUpperCase();
  if (/CANCEL/.test(s)) return "cancelled";
  if (/REJECT|FAIL/.test(s)) return "rejected";
  if (/ALLOT|COMPLET|PROCESSED|SETTLED/.test(s)) return "completed";
  return null;
}

/**
 * Stored orders (Laravel) whose BSE status has reached a final state they do not record yet.
 * Matched on BSE's order id only — a composite key could pin one order's news on another.
 */
function statusChanges(stored = [], live = []) {
  const byId = new Map(live.filter((o) => o?.id != null).map((o) => [String(o.id), o]));
  const out = [];
  for (const row of stored) {
    if (row?.id == null) continue;
    const hit = byId.get(String(row.id));
    const state = orderState(hit?.status);
    if (!state) continue;
    const details = {};
    if (Number(hit.units) > 0) details.allotted_units = Number(hit.units);
    if (Number(hit.nav) > 0) details.allotment_nav = Number(hit.nav);
    if (hit.isin) details.scheme_isin = String(hit.isin);
    if (hit.folio) details.folio = String(hit.folio);
    const changed = Object.entries(details).some(([key, value]) =>
      value !== ({ allotted_units: row.units, allotment_nav: row.nav, scheme_isin: row.isin, folio: row.folio })[key]);
    if (state === String(row.status || "").toLowerCase() && !changed) continue;
    out.push({
      bse_order_id: Number(row.id),
      state,
      ...(row.terminal ? { terminal: row.terminal } : {}),
      bse_status: String(hit.status).slice(0, 40),
      remarks: String(hit.remarks || "").slice(0, 300),
      ...details,
    });
  }
  return out;
}

/**
 * The units Laravel says one exchange allotted and the investor still has, as order_list-shaped
 * rows. Only completed orders with units count, and a folio sold down to nothing gives no rows. A
 * sale takes off what its units cost on average, so the amount left is never negative.
 */
function heldLots(stored = [], terminal = "NSE") {
  const folios = new Map();
  for (const o of oneEach(stored)) {
    const sell = o.type === "Redemption";
    if ((o.terminal || "BSE") !== terminal || orderState(o.status) !== "completed" || !(o.units > 0) || !(sell || /^(Purchase|SIP)$/.test(o.type))) continue;
    const code = String(o.scheme_bse_code || o.isin || "").trim();
    const folio = String(o.folio || "").trim();
    const key = `${code.toUpperCase()}|${folio}`;
    const f = folios.get(key) || { bought: 0, cost: 0, sold: 0, rows: [] };
    folios.set(key, f);
    if (sell) f.sold += o.units;
    else (f.bought += o.units), (f.cost += o.amount);
    f.rows.push({
      id: o.id, scheme: code, scheme_bse_code: o.scheme_bse_code, src_scheme_name: o.scheme_name, scheme_isin: o.isin, folio_num: folio,
      status: "ALLOTTED", trxn_type: sell ? "R" : "P", amount: o.amount, units: o.units, nav: o.nav, order_date: o.date,
    });
  }
  return [...folios.values()]
    .filter((f) => f.bought - f.sold > 0.0005)
    .flatMap((f) => f.rows.map((r) => (r.trxn_type === "R" ? { ...r, amount: (r.units * f.cost) / f.bought } : r)));
}

/** heldLots rows of one scheme (code or ISIN) and, when given, one folio. */
const lotsIn = (lots, scheme, folio) => {
  const want = String(scheme || "").trim().toUpperCase();
  const inFolio = String(folio || "").trim();
  return lots.filter((r) => [r.scheme, r.scheme_isin].some((c) => String(c || "").trim().toUpperCase() === want) && (!inFolio || r.folio_num === inFolio));
};

// BSE sends dd-mm-yyyy on some endpoints and an ISO date on others; compare as yyyy-mm-dd.
const ymd = (v) => {
  const s = String(v || "");
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = /^(\d{2})[-/](\d{2})[-/](\d{4})/.exec(s);
  return dmy ? `${dmy[3]}-${dmy[2]}-${dmy[1]}` : "";
};

/**
 * QA I52 — one page of an already merged, sorted history, filtered by state (pending /
 * completed / rejected / cancelled, the orderState model), date range and scheme name.
 * `total` is the filtered count before the page is cut, so the page count is honest.
 * ponytail: BSE's two legs and Laravel's rows are merged in memory first, so each page still
 * reads the whole list upstream; only the response is paged.
 */
function pageOrders(orders, { status, from, to, q, start, length } = {}) {
  const needle = String(q || "").trim().toLowerCase();
  const rows = orders.filter((o) => {
    if (status && (orderState(o.status) || "pending") !== status) return false;
    const day = ymd(o.date);
    if (from && !(day && day >= from)) return false;
    if (to && !(day && day <= to)) return false;
    return !needle || `${o.scheme_name} ${o.isin}`.toLowerCase().includes(needle);
  });
  const size = Math.min(100, Math.max(1, Math.floor(Number(length)) || 20));
  const offset = Math.max(0, Math.floor(Number(start)) || 0);
  const page = rows.slice(offset, offset + size);
  return { orders: page, count: page.length, total: rows.length };
}

const laravel = (path) => String(configData.investorUrl || "").replace(/\/investor-data\/?$/, path);
const headersOf = (req) => ({
  authorization: req.headers?.authorization,
  // Laravel binds the investor JWT to the caller's User-Agent; see storedOrders above.
  "user-agent": req.headers?.["user-agent"] || "",
  accept: "application/json",
});

/**
 * Tell Laravel which of the investor's orders BSE has settled. Laravel updates bse_orders and
 * notifies once per transition; a second report of the same state changes nothing there.
 * Never throws: this is bookkeeping riding on a page load, and BSE stays the authority.
 */
async function reportStatusChanges(req, changes = []) {
  if (!changes.length || !req?.headers?.authorization) return false;
  if (!process.env.ORDER_SYNC_SECRET) return false;
  try {
    await axios.post(laravel("/bse/order-status"), { updates: changes }, { timeout: 15000, headers: { ...headersOf(req), "X-Order-Sync-Secret": process.env.ORDER_SYNC_SECRET } });
    return true;
  } catch (err) {
    console.warn("[orders] status sync failed:", err.response?.status || err.message);
    return false;
  }
}

/**
 * Write one placed order to bse_orders — the record the investor-facing pages read. Used where
 * the SERVER placed the order (basket checkout), so the record does not depend on a browser
 * tab staying open after BSE accepted it. Same endpoint the single-fund pages post to.
 */
async function recordOrder(req, row) {
  if (!req?.headers?.authorization) return false;
  try {
    await axios.post(laravel("/bse/order"), row, { timeout: 15000, headers: headersOf(req) });
    return true;
  } catch (err) {
    console.error("[orders] could not record order", row?.bse_order_id, err.response?.status || err.message);
    return false;
  }
}

module.exports = { storedOrders, orderKey, normaliseType, orderState, statusChanges, heldLots, lotsIn, reportStatusChanges, recordOrder, pageOrders };
