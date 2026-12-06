// READ-ONLY probe: the NFO rows in BSE's scheme master, with the fields that describe them.
// Found 2026-12-06: BSE marks an NFO with scheme_offer_status "NFO" (29 of 28,140 rows) and
// carries nfo_open_date / nfo_close_date / nfo_allotment_date / scheme_nfo_date_time_detail.
// BSE is IP-whitelisted, so run this on the backend EC2:
//   docker compose exec -T api node - < deploy/probe-nfo-fields.js
const ctrl = require("/app/src/controllers/StarMFController");

const PICK = [
  "scheme_bse_code", "scheme_isin", "scheme_name", "scheme_amc_name", "scheme_plan", "scheme_option",
  "scheme_category", "scheme_sub_category", "scheme_type", "scheme_offer_status", "scheme_offer_type",
  "scheme_nfo_date_time_detail", "nfo_open_date", "nfo_close_date", "nfo_allotment_date", "reopen_date",
  "is_active", "amc_active_flag",
];

(async () => {
  await ctrl.loginFunc();
  const nfos = [];
  let first = null;
  for (let start = 0; ; start += 100) {
    const res = await ctrl.masterDataService.getSchemeMasterList(ctrl.accessToken, {
      data: { start, length: 100, fields: ["ALL"], count_only: false, filter_param: {}, search: {} },
    });
    const rows = res?.data?.lists || [];
    if (!rows.length) break;
    for (const r of rows) {
      if (!/^nfo$/i.test(String(r.scheme_offer_status || "").trim())) continue;
      first = first || Object.keys(r);
      const buy = (r.lumpsum || []).find((l) => /^purchase$/i.test(l?.scheme_transaction_type || ""));
      nfos.push({
        ...Object.fromEntries(PICK.map((k) => [k, r[k]])),
        min: buy?.scheme_transaction_single_details?.scheme_transaction_amt?.scheme_transaction_min_amt ?? null,
        window: [buy?.scheme_transaction_effective_start_date, buy?.scheme_transaction_effective_end_date],
      });
    }
    if (rows.length < 100) break;
  }
  // stdout to a pipe is async in Node: exit only once it has drained, or the tail is lost.
  process.stdout.write("\n@@RESULT@@" + JSON.stringify({ count: nfos.length, allKeys: first, nfos }) + "\n", () => process.exit(0));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
