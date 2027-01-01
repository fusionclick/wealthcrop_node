const test = require('node:test');
const assert = require('node:assert/strict');
const { configData } = require('../src/config');
const { requireLiveBse } = require('../src/middleware/requireInvestor');

test('production refuses UAT actions and incomplete live onboarding', () => {
  const NSE = ['NSE_LOGIN_ID', 'NSE_MEMBER_CODE', 'NSE_MEMBER_KEY', 'NSE_API_SECRET'];
  const keys = NSE.map((k) => process.env[k]);
  const before = { mode: process.env.NODE_ENV, url: configData.baseUrl };
  const probe = (path) => {
    const out = { continued: false };
    const res = { status(code) { out.http = code; return this; }, json(body) { out.code = body.code; } };
    requireLiveBse({ path }, res, () => { out.continued = true; });
    return out;
  };
  try {
    process.env.NODE_ENV = 'production';
    configData.baseUrl = 'https://starmfv2demo.bseindia.com';
    assert.equal(probe('/purchaseNewOrder').code, 'BSE_LIVE_UNAVAILABLE');
    configData.baseUrl = 'https://exchange.example.org';
    assert.equal(probe('/purchaseNewOrder').code, 'INVESTING_CLOSED'); // owner 2027-01-01: onboarding only
    for (const k of NSE) delete process.env[k];
    assert.equal(probe('/v2/add_ucc').code, 'LIVE_ONBOARDING_UNAVAILABLE');
    configData.baseUrl = 'https://starmfv2demo.bseindia.com';
    assert.equal(probe('/v2/add_ucc').code, 'BSE_LIVE_UNAVAILABLE');
    process.env.NODE_ENV = 'test';
    assert.equal(probe('/v2/add_ucc').continued, true);
  } finally {
    configData.baseUrl = before.url;
    NSE.forEach((k, i) => { if (keys[i] !== undefined) process.env[k] = keys[i]; });
    if (before.mode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = before.mode;
  }
});

test('production: every order, SIP, mandate, cancel and payment route answers 503, however its path is spelled', async () => {
  const axios = require('axios');
  const express = require('express');
  const source = require('node:fs').readFileSync(require.resolve('../src/route/all-routes/AllRoutes'), 'utf8');
  const listed = [...source.match(/exchangeActions = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const closed = [...listed.filter((p) => !p.endsWith('add_ucc')), '/getExchPgService', '/nse/mandate', '/pg/page'];
  assert.ok(closed.length > 25);
  const NSE = ['NODE_ENV', 'NSE_LOGIN_ID', 'NSE_MEMBER_CODE', 'NSE_MEMBER_KEY', 'NSE_API_SECRET'];
  const before = { env: NSE.map((k) => process.env[k]), url: configData.baseUrl, get: axios.get, post: axios.post };
  const app = express().use(express.json()).use('/api', require('../src/route/root-route/rootRoute'));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const ask = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method: 'POST' })).status;
  try {
    axios.get = axios.post = async () => { throw new Error('stub'); };
    NSE.forEach((k) => { process.env[k] = 'x'; }); // NSE configured must not open any of them
    process.env.NODE_ENV = 'production';
    configData.baseUrl = 'https://starmfv2demo.bseindia.com';
    for (const url of ['https://starmfv2demo.bseindia.com', 'https://starmfv2.bseindia.com']) for (const path of closed) for (const p of [path, `${path}/`, path.toUpperCase(), `${path}?a=1`]) {
      configData.baseUrl = url;
      assert.equal(await ask(p), 503, `${url} ${p}`);
    }
    for (const p of ['/pg/api/v2/add_ucc', '/pg/api/order_new%3Fadd_ucc', '/pg/api/order_new%23/add_ucc']) assert.equal(await ask(p), 503, p);
    assert.equal(await ask('/v2/add_ucc'), 401, 'open, for a signed-in investor');
  } finally {
    server.close();
    Object.assign(axios, { get: before.get, post: before.post });
    configData.baseUrl = before.url;
    NSE.forEach((k, i) => { if (before.env[i] === undefined) delete process.env[k]; else process.env[k] = before.env[i]; });
  }
});
