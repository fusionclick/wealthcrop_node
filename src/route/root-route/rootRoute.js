const express = require("express");
const allRoutes = require("../all-routes/AllRoutes");
const { requireLiveBse } = require("../../middleware/requireInvestor");

const router = express.Router();

// Express also matches "/PurchaseNewOrder/" to "/purchaseNewOrder", but the live-exchange gate in
// AllRoutes compares the exact text, so the path is put in its own spelling before it gets there.
router.use((req, _res, next) => {
  const asked = req.path.replace(/\/$/, "").toLowerCase();
  const own = allRoutes.stack.find((l) => typeof l.route?.path === "string" && l.route.path.toLowerCase() === asked)?.route.path;
  if (own && own !== req.path) req.url = own + req.url.slice(req.path.length);
  next();
});
// A payment route the gate's list in AllRoutes does not name.
router.post("/getExchPgService", requireLiveBse);

// Mount individual routes
router.use("/", allRoutes); 

module.exports = router;
