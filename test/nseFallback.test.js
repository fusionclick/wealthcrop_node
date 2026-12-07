// QA B3 — when BSE is unreachable the order goes to NSE; when BSE answers (even "no") it does not.
const test = require("node:test");
const assert = require("node:assert");
const c = require("../src/controllers/StarMFController");

const mockRes = () => {
  const r = { code: 200, body: undefined };
  r.status = (n) => ((r.code = n), r);
  r.json = (b) => ((r.body = b), r);
  return r;
};
const NSE_OK = { status: "success", exchange: "NSE", data: { items: [{ id: "432160000001" }] } };

async function run(bseReply, { fallback = async () => NSE_OK, token = "t", login } = {}) {
  const keep = { token: c.accessToken, login: c.loginFunc };
  c.accessToken = token;
  if (login) c.loginFunc = login;
  c.__stub = { place: async () => (typeof bseReply === "function" ? bseReply() : bseReply) };
  const res = mockRes();
  try {
    await c.executeWithRetry("__stub", "place", {}, res, undefined, { fallback });
  } finally {
    c.accessToken = keep.token;
    c.loginFunc = keep.login;
    delete c.__stub;
  }
  return res;
}

test("BSE's gateway 502/503, or a connection that never opened, routes the order to NSE", async () => {
  assert.equal((await run("<html>502 Bad Gateway</html>")).body.exchange, "NSE");
  assert.equal((await run(() => { throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); })).body.exchange, "NSE");
});

test("a lost or timed-out reply never goes to NSE — BSE may already have placed that order", async () => {
  let called = 0;
  const fallback = async () => (called++, NSE_OK);
  await run(undefined, { fallback });
  await run("<html>504 Gateway Time-out</html>", { fallback });
  await run(() => { throw Object.assign(new Error("timeout"), { code: "ECONNABORTED" }); }, { fallback });
  assert.equal(called, 0);
});

test("BSE login down routes to NSE", async () => {
  const res = await run({ status: "success" }, { token: null, login: async () => ({ status: "error", message: "BSE login unavailable" }) });
  assert.equal(res.body.exchange, "NSE");
});

test("a BSE answer — accepted or rejected — never reaches NSE", async () => {
  let called = 0;
  const fallback = async () => (called++, NSE_OK);
  const ok = await run({ status: "success", data: { items: [{ id: "5001" }] } }, { fallback });
  assert.equal(ok.body.data.items[0].id, "5001");
  const no = await run({ status: "error", messages: [{ field: "amount", errcode: "min" }] }, { fallback });
  assert.equal(no.code, 502);
  assert.equal(called, 0);
});

test("NSE refusing as well is reported as both exchanges failing, not as success", async () => {
  const res = await run("<html>502 Bad Gateway</html>", { fallback: async () => { throw new Error("Client not registered"); } });
  assert.equal(res.code, 502);
  assert.match(res.body.message, /BSE is unreachable and NSE did not accept it: Client not registered/);
});

test("without a fallback, behaviour is unchanged", async () => {
  const res = await run({ status: "error", message: "nope" }, { fallback: null });
  assert.equal(res.code, 502);
});
