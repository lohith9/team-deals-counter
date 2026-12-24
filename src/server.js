// Team Deals counter: a small web server on the shop's own computer. No outside packages.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openShop, Refuse } from "./shop.js";
import { makeLedger, NETWORKS, isAddress } from "./ledger.js";
import { qrSvg } from "./qr.js";

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8" };

export function readConfig(env = process.env) {
  const wallet = String(env.SHOP_WALLET || "").trim().toUpperCase();
  const problems = [];
  // Only a public address is ever needed. If a secret lands here, don't use it, keep it or log it.
  if (wallet && !isAddress(wallet)) problems.push(/^S[A-Z2-7]{55}$/.test(wallet) || wallet.split(/\s+/).length > 5
    ? "The wallet setting holds a secret, not an address. Remove it now. Team Deals only needs the public address, which starts with G, and never your passphrase."
    : "The wallet address in the settings isn't right. It has 56 characters and starts with G.");
  const network = env.PI_NETWORK === "mainnet" ? "mainnet" : "testnet";
  const pin = String(env.OWNER_PIN || "").trim();
  return { name: (String(env.SHOP_NAME || "").replace(/[\p{C}]/gu, "").trim() || "My shop").slice(0, 40), wallet: isAddress(wallet) ? wallet : "", network, pin, problems,
    base: env.LEDGER_URL || NETWORKS[network], dataDir: env.DATA_DIR || "./data", port: Number(env.PORT || 8080) };
}

export function createApp({ cfg, shop, ledger }) {
  const sessions = new Set(); let fails = 0, lockedUntil = 0;
  const same = (a, b) => { const h = (s) => crypto.createHash("sha256").update(s).digest(); return crypto.timingSafeEqual(h(a), h(b)); };
  const owner = (req) => !cfg.pin || sessions.has(String(req.headers["x-owner"] || ""));
  const needOwner = (req) => { if (!owner(req)) throw new Refuse("Type the owner PIN first", 401); };
  const done = (r) => { ledger?.nudge(); return r ?? { ok: true }; };

  const routes = {
    "GET /api/state": (req) => ({ shop: cfg.name, network: cfg.network, wallet: cfg.wallet, problems: cfg.problems, pin: !!cfg.pin, owner: owner(req), ledger: { ...ledger?.status }, now: Date.now(), ...shop.state() }),
    "POST /api/owner": (req, b) => {
      if (!cfg.pin) return { key: "" };
      if (Date.now() < lockedUntil) throw new Refuse("Too many wrong PINs. Wait a minute", 429);
      if (!same(String(b.pin || ""), cfg.pin)) { if (++fails >= 5) { fails = 0; lockedUntil = Date.now() + 60_000; } throw new Refuse("That PIN isn't right", 401); }
      fails = 0; const key = crypto.randomBytes(24).toString("base64url"); sessions.add(key); return { key };
    },
    "POST /api/deals": (req, b) => { needOwner(req); return { id: shop.addDeal(b) }; },
    "POST /api/deals/remove": (req, b) => { needOwner(req); shop.removeDeal(b.id); },
    "POST /api/reward": (req, b) => { needOwner(req); shop.setReward(b.reward); },
    "POST /api/orders": (req, b) => done({ id: shop.openOrder(b) }),
    "POST /api/orders/hold": (req, b) => done({ seat_code: shop.hold(b.id) }),
    "POST /api/orders/alone": (req, b) => done(shop.finishAlone(b.id)),
    "POST /api/orders/cancel": (req, b) => shop.cancel(b.id),
    "POST /api/orders/claim": (req, b) => shop.claim(b),
    "POST /api/orders/settle": (req, b) => shop.settle(b.id),
    "POST /api/orders/given": (req, b) => shop.given(b.id),
    // Practice only: pretend one person paid. It refuses to touch a real order.
    "POST /api/practice/pay": (req, b) => {
      const o = shop.order(b.id); if (!o.practice) throw new Refuse("Only practice orders can be paid this way", 403);
      const s = o.seats.find((x) => x.due); if (!s) throw new Refuse("Everyone has paid", 409);
      shop.payment({ tx: `practice-${crypto.randomUUID()}`, amount: s.due, from: `practice-${s.seat}`, at: Date.now() }, { practiceOrder: o.id });
    },
  };

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    const send = (status, body, type = "application/json; charset=utf-8", extra = {}) => {
      res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'",
        "Cross-Origin-Resource-Policy": "same-origin", ...extra });
      res.end(body);
    };
    try {
      if (req.method === "GET" && url.pathname === "/healthz") return send(200, "ok", TYPES[".txt"]);
      if (req.method === "GET" && url.pathname === "/api/wallet.svg") return cfg.wallet ? send(200, qrSvg(cfg.wallet), TYPES[".svg"]) : send(404, "{}");
      if (req.method === "GET" && url.pathname === "/api/sales.csv") return send(200, shop.csv(), "text/csv; charset=utf-8", { "Content-Disposition": `attachment; filename="team-deals-sales.csv"` });
      const handler = routes[`${req.method} ${url.pathname}`];
      if (handler) {
        let body = {};
        if (req.method === "POST") {
          // Another website open in the same browser can't send this header without asking us
          // first, and we never say yes. That stops it from pressing buttons here.
          if (req.headers["x-team-deals"] !== "1") throw new Refuse("Not allowed", 403);
          let raw = ""; for await (const c of req) { raw += c; if (raw.length > 10_000) throw new Refuse("Too long", 413); }
          try { body = JSON.parse(raw || "{}") || {}; } catch { throw new Refuse("That didn't arrive properly. Try again"); }
        }
        return send(200, JSON.stringify((await handler(req, body)) ?? { ok: true }));
      }
      if (req.method !== "GET") throw new Refuse("Not found", 404);
      const file = path.normalize(path.join(PUBLIC, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname)));
      if (!file.startsWith(PUBLIC + path.sep) || !TYPES[path.extname(file)] || !fs.existsSync(file)) return send(404, "Not found", TYPES[".txt"]);
      return send(200, fs.readFileSync(file), TYPES[path.extname(file)]);
    } catch (e) {
      if (!(e instanceof Refuse)) console.error(e);
      return send(e instanceof Refuse ? e.status : 500, JSON.stringify({ error: e instanceof Refuse ? e.message : "Something went wrong here. Try again" }));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = readConfig();
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const shop = openShop({ file: path.join(cfg.dataDir, "counter.db"), wallet: cfg.wallet });
  const ledger = makeLedger({ shop, wallet: cfg.wallet, base: cfg.base });
  if (cfg.wallet) ledger.start(); else setInterval(() => shop.tidy(), 5000).unref();
  const server = createApp({ cfg, shop, ledger }).listen(cfg.port, () => console.log(`Team Deals counter on port ${cfg.port}, Pi ${cfg.network}, wallet ${cfg.wallet ? `ending ${cfg.wallet.slice(-4)}` : "not set"}`));
  const stop = () => { ledger.stop(); server.close(() => { shop.close(); process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}
