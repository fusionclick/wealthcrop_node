require("./config");

const http = require("http");
const express = require("express");
const cors = require("cors");
const dns = require("dns");
const rootRoute = require("./route/root-route/rootRoute");
const StarMFController = require("./controllers/StarMFController");
const { warmCatalogue } = require("./mf/catalogue");
const { attachNavSocket } = require("./mf/navSocket");

if (typeof dns.setDefaultResultOrder === "function") {
  dns.setDefaultResultOrder("ipv4first");
}

const app = express();

// ponytail: lock CORS to known frontends
const allowedOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "https://wealthcrop.co.in",
  "https://www.wealthcrop.co.in",
  "https://wealthcrop.co",
  "https://www.wealthcrop.co",
  "https://khelobindass.com",
  "https://www.khelobindass.com",
  // A local dev frontend on another port (5173 is often taken), e.g.
  // CORS_EXTRA_ORIGINS=http://localhost:5181 — unset everywhere else, so nothing changes there.
  ...String(process.env.CORS_EXTRA_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
];
app.use(
  cors({
    origin(origin, cb) {
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
      return cb(null, false);
    },
  })
);
app.options("*", cors({ origin: allowedOrigins }));
// A CAS PDF arrives base64 in the body, so this one route needs room. Registered first
// because express.json() skips a request whose body is already parsed — every other route
// therefore keeps the 100kb default rather than the whole API inheriting a 25mb ceiling.
app.use("/api/cas/import", express.json({ limit: "25mb" }));
// Laravel sends one signed form or cheque image (4 MB at most) as base64.
app.use("/api/internal/nse/onboarding", express.json({ limit: "6mb" }));
app.use(express.json());

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

// Dev request log — shows in this terminal (method, path, status, UI screen)
if (process.env.NODE_ENV !== "production") {
  app.use((req, res, next) => {
    const start = Date.now();
    const screen = req.headers["x-client-screen"] || "—";
    res.on("finish", () => {
      console.log(
        `[Node] ${new Date().toLocaleTimeString()} ${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - start}ms) | UI: ${screen}`
      );
    });
    next();
  });
}

// ponytail: BSE ko ping nahi karta — health check production API par load nahi daalna chahiye
app.get("/health", (req, res) =>
  res.json({ status: "ok", uptime: Math.round(process.uptime()) })
);
app.get("/", (req, res) => res.redirect("/health"));

// All BSE routes live under /api — matches VITE_NODE_URL=http://host:3000/api
app.use("/api", rootRoute);

const port = process.env.PORT || 3000;
const server = http.createServer(app);
attachNavSocket(server, StarMFController);
server.listen(port, () => {
  console.log(`WealthCrop BSE proxy listening on port ${port}`);
  // ponytail: master index warm kar lo. Build ~5.8 minute ka hai; iske bina pehla investor
  // hi wo intezar shuru karta hai (usay cold page milta hai, par catalogue-wide totals tab
  // tak nahi). Fail ho jaye to koi baat nahi — getCatalogue khud dobara try karta hai.
  warmCatalogue(StarMFController).catch(() => {});
});
