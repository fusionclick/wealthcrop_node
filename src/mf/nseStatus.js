// Where the orders NSE holds stand now, for the scheduled poll (pollOrderStatus). Read-only.
// Field names, limits and status words are from NSEMF_API_Details v1.9.8:
//   - ALLOTMENT_STATEMENT / REDEMPTION_STATEMENT: dates DD-MM-YYYY, 30 days; the allotted NAV and
//     units. A valid row with both is the only thing that completes an order.
//   - ORDER_STATUS: dates YYYY-MM-DD, 7 days; order_status "VALID/INVALID" and a free-text remark.
//     INVALID is the only word that ends an order without units. VALID says nothing final.
// Each takes at most 50 order ids and says it ignores the other filters, dates included, once ids
// are given. The dates still cover every order asked about, in case it does not.
const { nsePost } = require("./nse");
const { statusChanges } = require("./storedOrders");

const MAX_IDS = 50;
const text = (v) => String(v ?? "").trim().replace(/^-$/, "");
const istDay = (ms) => new Date(ms + 5.5 * 3600000).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const ddmmyyyy = (day) => day.split("-").reverse().join("-");

/** A statement row in the shape statusChanges reads, or null when it is not a full allotment. */
function allotted(row) {
  const units = Number(row.allottedqty);
  const nav = Number(row.allottednav);
  if (text(row.validflag).toUpperCase() !== "Y" || !(units > 0) || !(nav > 0)) return null;
  return { status: "ALLOTTED", units, nav, isin: text(row.isin), folio: text(row.foliono) };
}

/** An ORDER_STATUS row when NSE refused or cancelled the order, or null while it can still move. */
function refused(row) {
  const remark = text(row.order_remark);
  if (text(row.order_status).toUpperCase() !== "INVALID") return null;
  // INVALID next to one of these contradicts itself: leave the order pending.
  if (/PENDING|AWAIT|PROVISIONAL|NOT INITIATED|ALLOTMENT DONE/i.test(remark)) return null;
  // The investor reads the remark, and investor text never names the exchange.
  return { status: /CANCEL/i.test(remark) ? "CANCELLED" : "REJECTED", remarks: remark.replace(/\b(NSE|BSE)\b/gi, "the exchange") };
}

/**
 * items: [{ ucc, stored: [orders as orders:poll sends them] }] -> [{ ucc, updates }].
 * Never throws. Calls per run: 2 for every 50 orders, plus 1 for every 7-day span (at most 5 in
 * the 30-day poll) that still has an undecided order.
 */
async function nseUpdates(items, { post = nsePost, now = Date.now(), until = Infinity } = {}) {
  const today = istDay(now);
  const orders = items.flatMap(({ ucc, stored }) =>
    stored.filter((o) => o?.id != null).map((o) => {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(o.placed_on || "") && o.placed_on < today ? o.placed_on : today;
      return { ucc, id: String(o.id), day, live: null };
    }));

  let calls = 0;
  let down = false;
  const ask = async (report, body, batch) => {
    if (!batch.length || down || Date.now() > until) return [];
    calls += 1;
    try {
      const reply = await post(`reports/${report}`, { ...body, order_ids: batch.map((o) => o.id).join(",") }, { timeout: 20000 });
      return Array.isArray(reply?.report_data) ? reply.report_data : [];
    } catch (e) {
      // A refusal may only mean "no record"; no answer at all means the next call would wait too.
      down = !e.body || e.status >= 500;
      console.warn(`[nse] ${report} failed:`, e.message);
      return [];
    }
  };
  // Same order id AND client code. Rows that disagree about one order decide nothing.
  const settle = (batch, rows, idKey, uccKey, read) => {
    for (const o of batch) {
      const said = rows.filter((r) => text(r[idKey]) === o.id && text(r[uccKey]) === o.ucc).map(read);
      if (said.length && said.every((v) => v && JSON.stringify(v) === JSON.stringify(said[0]))) o.live = { id: o.id, ...said[0] };
    }
  };

  const range = {
    from_date: ddmmyyyy(addDays(today, -29)), to_date: ddmmyyyy(today), order_type: "ALL", sub_order_type: "ALL",
    client_code: "", transaction_type: "", order_status: "", settlement_type: "", member_unique_ids: "",
  };
  for (let i = 0; i < orders.length; i += MAX_IDS) {
    for (const report of ["ALLOTMENT_STATEMENT", "REDEMPTION_STATEMENT"]) {
      const batch = orders.slice(i, i + MAX_IDS).filter((o) => !o.live);
      settle(batch, await ask(report, range, batch), "orderno", "clientcode", allotted);
    }
  }

  let left = orders.filter((o) => !o.live).sort((a, b) => a.day.localeCompare(b.day));
  while (left.length) {
    const from = left[0].day;
    const to = [addDays(from, 6), today].sort()[0];
    const batch = left.filter((o) => o.day <= to).slice(0, MAX_IDS);
    left = left.slice(batch.length);
    const body = { from_date: from, to_date: to, trans_type: "ALL", order_type: "ALL", sub_order_type: "ALL" };
    settle(batch, await ask("ORDER_STATUS", body, batch), "order_id", "client_code", refused);
  }

  if (orders.length) console.log(`[nse] order poll: ${orders.length} orders, ${calls} calls`);
  return items
    .map(({ ucc, stored }) => ({ ucc, updates: statusChanges(stored, orders.filter((o) => o.ucc === ucc && o.live).map((o) => o.live)) }))
    .filter((u) => u.updates.length);
}

module.exports = { nseUpdates };
