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

test("NSE refusing as well is a failure that names neither exchange; an unanswered NSE is not a refusal", async () => {
  const refuse = (message, over) => async () => { throw Object.assign(new Error(message), over); };
  const res = await run("<html>502 Bad Gateway</html>", { fallback: refuse("Client not registered on NSE", { body: {} }) });
  assert.equal(res.code, 502);
  assert.equal(res.body.message, "The exchange did not accept the order: Client not registered on the exchange");
  assert.match((await run("<html>502 Bad Gateway</html>", { fallback: refuse("timeout") })).body.message, /may still have been placed/);
  assert.equal((await run("<html>502 Bad Gateway</html>", { fallback: refuse("No scheme", { notSent: true }) })).body.message, "No order was placed: No scheme");
});

test("without a fallback, behaviour is unchanged", async () => {
  const res = await run({ status: "error", message: "nope" }, { fallback: null });
  assert.equal(res.code, 502);
});
