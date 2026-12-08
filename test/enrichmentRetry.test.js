// A feed error (timeout / 429 / 5xx) must not be cached like "the feed has no such scheme":
// that used to blank the fund's AUM, rating and returns for 6 hours.
const { test } = require("node:test");
const assert = require("node:assert");
const http = require("node:http");

test("a feed error is retried after minutes, not hours", async () => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls++;
    if (calls === 1) return res.writeHead(500).end();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([{ aum: 10000 }]));
  });
  await new Promise((r) => server.listen(0, r));
  process.env.MF_ENRICH_URL = `http://127.0.0.1:${server.address().port}`;
  const { getEnrichment } = require("../src/mf/kuvera");
  const realNow = Date.now;
  try {
    assert.equal(await getEnrichment("X-GR"), null);
    Date.now = () => realNow() + 11 * 60 * 1000;
    assert.equal((await getEnrichment("X-GR"))?.aum, 1000);
  } finally {
    Date.now = realNow;
    server.close();
  }
});
