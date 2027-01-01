// Client 2026-12-13 — the two read-only routes the admin order form fills itself from.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const nseOrders = require("../src/mf/nseOrders");
const StarMF = require("../src/controllers/StarMFController");

describe("admin order form routes", () => {
  let server, base, asked;
  const saved = { secret: process.env.ORDER_SYNC_SECRET, master: nseOrders.nseMaster, call: StarMF.handleTrxnRequest };
  const post = (path, body, headers = {}) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  before(async () => {
    process.env.ORDER_SYNC_SECRET = "shh";
    StarMF.handleTrxnRequest = async (_m, reqObj, res, map) => {
      asked = reqObj;
      return res.json(map({ status: "success", data: { lists: [{ ucc: "U1", reg_no: 1, sxp_type: "SIP" }, { ucc: "U2", reg_no: 2, sxp_type: "SIP" }] } }));
    };
    const app = express();
    app.use(express.json());
    app.use(require("../src/route/all-routes/AllRoutes"));
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.close();
    nseOrders.nseMaster = saved.master;
    StarMF.handleTrxnRequest = saved.call;
    if (saved.secret === undefined) delete process.env.ORDER_SYNC_SECRET;
    else process.env.ORDER_SYNC_SECRET = saved.secret;
  });

  it("lists SIPs only with the service secret, only for the named UCC", async () => {
    assert.equal((await post("/internal/getAllXsp", { ucc: "U1" })).status, 403);
    assert.equal((await post("/internal/getAllXsp", {}, { "x-order-sync-secret": "shh" })).status, 422);
    const out = await (await post("/internal/getAllXsp", { ucc: "U1" }, { "x-order-sync-secret": "shh" })).json();
    assert.deepEqual(out.data.lists.map((r) => r.reg_no), [1]);
    assert.deepEqual(asked.data.search, { value: "U1" });
  });

  it("finds the scheme on NSE by ISIN, and answers null when NSE is down", async () => {
    nseOrders.nseMaster = async () => [{ code: "N1", isin: "INF179K01582", buy: true, sell: true, min: 100 }];
    assert.deepEqual((await (await post("/nse-scheme", { isin: "inf179k01582" })).json()).data, { code: "N1", min: 100, buy: true, sell: true });
    nseOrders.nseMaster = async () => { throw new Error("down"); };
    assert.equal((await (await post("/nse-scheme", { isin: "INF179K01582" })).json()).data, null);
    assert.equal((await post("/nse-scheme", { isin: "x" })).status, 422);
  });
});
