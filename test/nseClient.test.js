// QA B3 — the NSE client: password scheme NSE can decrypt, and failures that throw.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const { nsePost, NseError, encryptedPassword } = require("../src/mf/nse");

test("encrypted password decrypts with the member key back to secret|random", () => {
  const [ivHex, saltHex, enc] = Buffer.from(encryptedPassword("S3cret", "MemberKey123"), "base64").toString().split("::");
  const key = crypto.pbkdf2Sync("MemberKey123", Buffer.from(saltHex, "hex"), 1000, 16, "sha1");
  const d = crypto.createDecipheriv("aes-128-cbc", key, Buffer.from(ivHex, "hex"));
  const plain = Buffer.concat([d.update(Buffer.from(enc, "base64")), d.final()]).toString();
  assert.match(plain, /^S3cret\|\d+$/);
});

const withEnv = async (fn) => {
  const keep = { ...process.env };
  Object.assign(process.env, { NSE_LOGIN_ID: "u", NSE_MEMBER_CODE: "1", NSE_MEMBER_KEY: "k", NSE_API_SECRET: "s", NSE_BASE_URL: "https://proxy.test" });
  try { await fn(); } finally { process.env = keep; }
};
const http = (status, data) => ({ post: async (url, body, opts) => ({ status, data: typeof data === "string" ? data : JSON.stringify(data), url, opts }) });

test("an NSE 'F' body, an HTTP error, or no credentials all throw — never a silent success", async () => {
  await withEnv(async () => {
    await assert.rejects(nsePost("reports/MASTER_DOWNLOAD", {}, { http: http(200, { response_status: "F", response_status_remarks: "No Record Found!!" }) }), /No Record Found/);
    await assert.rejects(nsePost("x", {}, { http: http(403, { status: "403 FORBIDDEN", message: "IP Address not mapped with user." }) }), NseError);
    await assert.rejects(nsePost("x", {}, { http: http(200, { status: "fail", remark: "Invalid order" }) }), /Invalid order/);
    const ok = await nsePost("reports/MASTER_DOWNLOAD", { file_type: "SCH" }, { http: http(200, "Scheme Code|ISIN\nA|B") });
    assert.equal(ok, "Scheme Code|ISIN\nA|B");
  });
  const keep = { ...process.env };
  delete process.env.NSE_LOGIN_ID;
  try { await assert.rejects(nsePost("x", {}), /not configured/); } finally { process.env = keep; }
});
