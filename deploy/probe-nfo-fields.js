// READ-ONLY probe: how does BSE's scheme master mark a New Fund Offer?
// Client 2026-12-06 wants NFOs fed automatically from BSE (manual entry stays as the backup),
// and nobody has seen an NFO row yet: the local snapshot keeps only transactable schemes.
// BSE is IP-whitelisted, so run this on the backend EC2:
//   docker compose exec -T api node - < deploy/probe-nfo-fields.js
const ctrl = require("/app/src/controllers/StarMFController");

(async () => {
  await ctrl.loginFunc();
  const status = {};
  const nfoKeys = new Set();
  const recent = [];
  const soon = Date.now() - 90 * 86400000;
  for (let start = 0; ; start += 100) {
    const res = await ctrl.masterDataService.getSchemeMasterList(ctrl.accessToken, {
      data: { start, length: 100, fields: ["ALL"], count_only: false, filter_param: {}, search: {} },
    });
    const rows = res?.data?.lists || [];
    if (!rows.length) break;
    for (const r of rows) {
      const s = String(r.scheme_offer_status ?? "<none>");
      status[s] = (status[s] || 0) + 1;
      for (const k of Object.keys(r)) if (/nfo|offer|launch|allot|reopen|close/i.test(k)) nfoKeys.add(k);
      const buy = (r.lumpsum || []).find((l) => /^purchase$/i.test(l?.scheme_transaction_type || ""));
      const from = Date.parse(buy?.scheme_transaction_effective_start_date);
      if ((Number.isFinite(from) && from > soon) || !/^open$/i.test(s)) {
        if (recent.length < 25) recent.push({ code: r.scheme_bse_code, name: r.scheme_name, status: s, purchase: buy, ...Object.fromEntries([...nfoKeys].map((k) => [k, r[k]])) });
      }
    }
    if (rows.length < 100) break;
  }
  console.log(JSON.stringify({ status, nfoKeys: [...nfoKeys], sample: recent }, null, 2));
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
