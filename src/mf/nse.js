// QA B3 — NSE NMF II (NSE Invest) client. Auth per NSEMF_API_Details v1.9.5 "Common
// Authentication": Authorization = Basic base64(login_id : encrypted password), where the
// encrypted password is base64(hex iv :: hex salt :: AES-128-CBC(api_secret|random)) keyed by
// PBKDF2-SHA1(member key, salt, 1000 rounds, 16 bytes) — same as admin_php App\Support\Nse.
//
// NSE answers only IP-mapped servers. This backend (13.203.216.202) is not mapped, so
// NSE_BASE_URL points at api.wealthcrop.in (35.154.181.177, mapped), whose nginx forwards
// /nsemfdesk/ to www.nseinvest.com for this server's IP only.
// Akamai drops requests without browser-like headers ("Connection level pre-requisite"),
// hence the extra headers.
//
// Unlike the BSE SDK, every failure THROWS (HTTP >= 400, unreachable, or a JSON body with
// status "F"/"fail") — a swallowed NSE error would look like a placed order.
const crypto = require("crypto");
const axios = require("axios");

const env = (k) => String(process.env[k] || "").trim();
const configured = () => ["NSE_LOGIN_ID", "NSE_MEMBER_CODE", "NSE_MEMBER_KEY", "NSE_API_SECRET"].every((k) => env(k));
// NSE_ENV=uat is NSE's test system (API document p.4). Unset means production, as before.
const uat = () => env("NSE_ENV").toLowerCase() === "uat";
const baseUrl = () => (env("NSE_BASE_URL") || (uat() ? "https://nseinvestuat.nseindia.com" : "https://www.nseinvest.com")).replace(/\/$/, "");
/** Test data must never reach the real exchange, nor a real investor the test one. */
function environmentProblem() {
  const testHost = /uat/i.test(new URL(baseUrl()).hostname);
  if (uat() !== testHost) return "NSE_ENV and NSE_BASE_URL point at different NSE systems.";
  return uat() && process.env.NODE_ENV === "production" ? "The production server cannot use NSE's test system." : "";
}

function encryptedPassword(apiSecret, memberKey) {
  const iv = crypto.randomBytes(16);
  const salt = crypto.randomBytes(16);
  const key = crypto.pbkdf2Sync(memberKey, salt, 1000, 16, "sha1");
  const c = crypto.createCipheriv("aes-128-cbc", key, iv);
  const enc = Buffer.concat([c.update(`${apiSecret}|${crypto.randomInt(1, 1e10)}`), c.final()]).toString("base64");
  return Buffer.from(`${iv.toString("hex")}::${salt.toString("hex")}::${enc}`).toString("base64");
}

function headers() {
  const pwd = encryptedPassword(env("NSE_API_SECRET"), env("NSE_MEMBER_KEY"));
  return {
    "Content-Type": "application/json",
    memberId: env("NSE_MEMBER_CODE"),
    Authorization: `Basic ${Buffer.from(`${env("NSE_LOGIN_ID")}:${pwd}`).toString("base64")}`,
    "User-Agent": "PostmanRuntime/7.43.0",
    Accept: "*/*",
    "Accept-Language": "en-US",
    "Accept-Encoding": "gzip, deflate",
    Connection: "keep-alive",
    Referer: "www.google.com",
  };
}

class NseError extends Error {
  constructor(message, { status = null, body = null, notSent = false } = {}) {
    super(message);
    this.name = "NseError";
    this.status = status;
    this.body = body;
    // True only when NSE certainly placed nothing, so another exchange may take the order.
    this.notSent = notSent;
  }
}

// NSE's failure remark lives under different keys per API (response_status_remarks,
// error_remark, remark, message); the first non-empty one is the reason.
const remarkOf = (b) =>
  b && typeof b === "object" ? [b.response_status_remarks, b.error_remark, b.remark, b.message].find((v) => v && String(v).trim()) || null : null;
const failed = (b) => b && typeof b === "object" && /^(f|fail|failed|failure)$/i.test(String(b.response_status ?? b.status ?? "").trim());

/** POST /nsemfdesk/api/<version>/<path>. Parsed JSON, or the raw text for file downloads. */
async function nsePost(path, body, { timeout = 60000, http = axios, version = "v2" } = {}) {
  if (!configured()) throw new NseError("NSE is not configured.", { notSent: true });
  const wrong = environmentProblem();
  if (wrong) throw new NseError(wrong, { notSent: true });
  let res;
  try {
    res = await http.post(`${baseUrl()}/nsemfdesk/api/${version}/${path}`, body, {
      headers: headers(),
      timeout,
      validateStatus: () => true,
      responseType: "text",
      transformResponse: (r) => r,
    });
  } catch (err) {
    throw new NseError(`NSE unreachable: ${err.message}`);
  }
  let data = res.data;
  try {
    data = JSON.parse(res.data);
  } catch {
    /* MASTER_DOWNLOAD answers a pipe-delimited file, not JSON */
  }
  if (res.status >= 400 || failed(data)) {
    throw new NseError(remarkOf(data) || `NSE answered ${res.status}`, { status: res.status, body: data });
  }
  return data;
}

module.exports = { nsePost, NseError, configured, environmentProblem, encryptedPassword, remarkOf };
