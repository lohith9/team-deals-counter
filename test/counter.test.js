import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { toUnits, fromUnits, amountsFor } from "../src/amounts.js";
import { openShop, PAY_WINDOW, HOLD_WINDOW } from "../src/shop.js";
import { makeLedger } from "../src/ledger.js";
import { createApp, readConfig } from "../src/server.js";
import { qrMatrix } from "../src/qr.js";

const W = "G" + "A".repeat(55), DAY = 86_400_000;
let n = 0;
function setup() {
  const c = { t: Date.UTC(2026, 11, 24, 15) };
  const shop = openShop({ file: ":memory:", wallet: W, now: () => c.t });
  const deal = shop.addDeal({ title: "2 coffees", alone: "100", team: "80", size: 2 });
  const pay = (amount, from = "GX" + ++n, over = {}) => shop.payment({ tx: "tx" + ++n, amount, from, at: c.t, ...over });
  return { c, shop, deal, pay };
}

test("amounts are exact and never above the price", () => {
  assert.equal(fromUnits(toUnits("0.1") + toUnits("0.2")), "0.3");
  const first = (p, n) => { const out = []; for (const a of amountsFor(p)) { out.push(a); if (out.length === n) break; } return out; };
  assert.deepEqual(first("80", 3), ["79.99", "79.98", "79.97"]); // short enough to type
  assert.deepEqual(first("1", 2), ["0.999", "0.998"]);
  assert.deepEqual(first("2.5", 1), ["2.499"]);
  for (const p of ["80", "1", "0.05", "2500", "0.0000005"]) { const all = [...amountsFor(p)]; assert.equal(new Set(all).size, all.length); for (const a of all) assert.ok(Number(a) < Number(p) && Number(a) > 0 && (Number(p) < 0.001 || Number(a) >= Number(p) * 0.99), `${p} ${a}`); }
  for (const bad of ["", "-1", "1e3", "1,5", "0x10", "1.12345678", "NaN"]) assert.throws(() => toUnits(bad), undefined, bad);
});

test("two people pay their own amounts, the team price unlocks, then it is handed over", () => {
  const { shop, deal, pay } = setup();
  const id = shop.openOrder({ deal_id: deal });
  const [a, b] = shop.order(id).seats;
  assert.notEqual(a.due, b.due);
  for (const s of [a, b]) assert.ok(Number(s.due) < 80 && Number(s.due) >= 79.9);
  assert.throws(() => shop.given(id), /every payment/);
  assert.equal(pay(b.due).seat, 2);
  assert.equal(shop.order(id).status, "open");
  assert.equal(pay(a.due).seat, 1);
  assert.equal(shop.order(id).status, "paid");
  shop.given(id);
  assert.equal(shop.state().stats.teams, 1);
});

test("the same transaction counts once, and a wrong amount never fills a seat", () => {
  const { shop, deal, pay } = setup();
  const id = shop.openOrder({ deal_id: deal }), [a, b] = shop.order(id).seats;
  pay(a.due, "GP", { tx: "same" });
  assert.equal(pay(b.due, "GP", { tx: "same" }), null);
  assert.equal(pay("80"), null);        // round amount: shown to the shop, not guessed
  assert.equal(pay("0.0001"), null);    // dust: ignored
  assert.equal(shop.order(id).seats[1].paid, null);
  assert.deepEqual(shop.state().loose.map((l) => l.amount), ["80"]);
});

test("a payment sent before the order opened can't fill it", () => {
  const { c, shop, deal, pay } = setup();
  const id = shop.openOrder({ deal_id: deal });
  assert.equal(pay(shop.order(id).seats[0].due, "GP", { at: c.t - 60_000 }), null);
});

test("one person can keep the seat for a day, and a second person fills it later", () => {
  const { c, shop, deal, pay } = setup();
  const id = shop.openOrder({ deal_id: deal });
  assert.throws(() => shop.hold(id), /Nobody has paid/);
  pay(shop.order(id).seats[0].due);
  const code = shop.hold(id);
  assert.match(code, /^[A-Z0-9]{4}$/);
  c.t += 20 * 3_600_000; shop.tidy();
  assert.equal(shop.order(id).seat_code, code);
  pay(shop.order(id).seats[1].due);
  assert.equal(shop.order(id).status, "paid");
});

test("or finish alone by paying the difference, exactly the price alone in total", () => {
  const { shop, deal, pay } = setup();
  const id = shop.openOrder({ deal_id: deal });
  pay(shop.order(id).seats[0].due, "GP");
  shop.finishAlone(id);
  assert.throws(() => shop.finishAlone(id), /already/);
  const o = shop.order(id);
  assert.equal(o.seats.length, 1);
  assert.ok(Number(o.seats[0].due) < 20 && Number(o.seats[0].due) >= 19.9);
  pay(o.seats[0].due, "GP");
  assert.equal(shop.order(id).status, "paid");
  assert.ok(Number(shop.order(id).seats[0].paid) <= 100);
});

test("money is never forgotten: an order with a payment can't just expire", () => {
  const { c, shop, deal, pay } = setup();
  const paidId = shop.openOrder({ deal_id: deal }), emptyId = shop.openOrder({ deal_id: deal });
  const first = shop.order(paidId).seats[0].due; pay(first);
  c.t += PAY_WINDOW + 1; shop.tidy();
  assert.equal(shop.order(emptyId).status, "expired");
  assert.equal(shop.order(paidId).status, "held");
  c.t += HOLD_WINDOW + 1; shop.tidy();
  assert.equal(shop.order(paidId).status, "unfilled");      // stays on screen until the shop pays it back
  assert.ok(shop.state().orders.some((o) => o.id === paidId));
  shop.settle(paidId);
  const again = shop.openOrder({ deal_id: deal }); pay(shop.order(again).seats[0].due);
  assert.equal(shop.cancel(again).give_back, shop.order(again).seats[0].paid);
});

test("a wallet is a loyalty card: visits count by day, and no address is stored", () => {
  const { c, shop, deal, pay } = setup();
  const buy = () => { const id = shop.openOrder({ deal_id: deal, alone: true }); pay(shop.order(id).seats[0].due, "GREGULAR"); return shop.order(id).seats[0]; };
  assert.equal(buy().visit, 1);
  assert.equal(buy().visit, 1); // same day
  let s; for (let i = 2; i <= 10; i++) { c.t += DAY; s = buy(); assert.equal(s.visit, i); }
  assert.equal(s.reward, true);
  assert.deepEqual([shop.state().stats.people, shop.state().stats.came_back], [1, 1]);
  assert.ok(!JSON.stringify(shop.state()).includes("GREGULAR") && !shop.csv().includes("GREGULAR"));
});

test("two seats paid from one wallet are pointed out", () => {
  const { shop, deal, pay } = setup();
  const id = shop.openOrder({ deal_id: deal });
  for (const s of shop.order(id).seats) pay(s.due, "GSAME");
  assert.equal(shop.order(id).same_wallet, true);
});

test("practice never mixes with real money or numbers", () => {
  const { shop, deal, pay } = setup();
  const id = shop.openOrder({ deal_id: deal, practice: true }), due = shop.order(id).seats[0].due;
  assert.equal(pay(due), null); // a real payment can't fill a practice seat
  assert.equal(shop.listening(), false);
  shop.payment({ tx: "p1", amount: due, from: "practice-1", at: Date.UTC(2026, 11, 24, 15) }, { practiceOrder: id });
  assert.ok(shop.order(id).seats[0].paid);
  assert.equal(shop.state().stats.people, 0);
});

test("the ledger reader takes only good payments to this wallet and carries on from where it was", async () => {
  const { shop, deal, c } = setup();
  const id = shop.openOrder({ deal_id: deal }), [a, b] = shop.order(id).seats;
  const rec = (i, o) => ({ paging_token: String(i), type: "payment", asset_type: "native", to: W, from: "GBUYER" + i, transaction_hash: "h" + i, transaction_successful: true, created_at: new Date(c.t).toISOString(), ...o });
  const pages = [[rec(3, { amount: a.due }), rec(2, { amount: b.due, transaction_successful: false }), rec(1, { amount: b.due, to: "GOTHER" })], [rec(4, { amount: b.due, asset_type: "credit_alphanum4" }), rec(5, { amount: b.due })]];
  const urls = [];
  const ledger = makeLedger({ shop, wallet: W, base: "http://ledger", log: {}, fetchFn: async (u) => { urls.push(u); return { ok: true, status: 200, json: async () => ({ _embedded: { records: pages.shift() || [] } }) }; } });
  await ledger.once();
  assert.equal(shop.order(id).seats[1].paid, null);
  await ledger.once();
  assert.equal(shop.order(id).status, "paid");
  assert.match(urls[1], /cursor=3/);
});

test("settings: a secret in the wallet box is refused and never echoed", () => {
  const secret = "S" + "B".repeat(55), words = Array(24).fill("apple").join(" ");
  for (const v of [secret, words]) { const c = readConfig({ SHOP_WALLET: v }); assert.equal(c.wallet, ""); assert.match(c.problems[0], /secret/); assert.ok(!JSON.stringify(c).toUpperCase().includes(v.toUpperCase())); }
  assert.equal(readConfig({ SHOP_WALLET: W, PI_NETWORK: "mainnet" }).network, "mainnet");
  assert.equal(readConfig({}).network, "testnet");
});

test("web: other sites can't press buttons, the owner PIN guards deals, files stay inside public", async () => {
  const shop = openShop({ file: ":memory:", wallet: W });
  const srv = createApp({ cfg: { ...readConfig({ SHOP_WALLET: W, OWNER_PIN: "482910" }) }, shop, ledger: null });
  await new Promise((r) => srv.listen(0, r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (p, b, h = { "X-Team-Deals": "1" }) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", ...h }, body: JSON.stringify(b) });
  const deal = { title: "Tea", alone: "5", team: "4", size: 2 };
  assert.equal((await post("/api/deals", deal, {})).status, 403);
  assert.equal((await post("/api/deals", deal)).status, 401);
  const { key } = await (await post("/api/owner", { pin: "482910" })).json();
  assert.equal((await post("/api/deals", deal, { "X-Team-Deals": "1", "X-Owner": key })).status, 200);
  assert.equal((await fetch(base + "/api/state", { method: "OPTIONS", headers: { Origin: "https://evil.example" } })).headers.get("access-control-allow-origin"), null);
  const raw = await new Promise((r) => http.get({ port: srv.address().port, path: "/..%2fsrc%2fserver.js" }, (x) => r(x.statusCode)));
  assert.equal(raw, 404);
  const id = (await (await post("/api/orders", { deal_id: 1 })).json()).id;
  assert.equal((await post("/api/practice/pay", { id })).status, 403); // never on a real order
  for (let i = 0; i < 5; i++) await post("/api/owner", { pin: "000000" });
  assert.equal((await post("/api/owner", { pin: "482910" })).status, 429);
  srv.close(); srv.closeAllConnections();
});

test("QR codes have the right size and finder patterns", () => {
  const q = qrMatrix(W);
  assert.equal(q.length, 33); // 56 bytes at level M is version 4
  assert.deepEqual(q[0].slice(0, 8), [1, 1, 1, 1, 1, 1, 1, 0]);
});

// The first real payment made to this app, on Pi Testnet on Dec 24, 2026. The screen asked for
// 0.9963 and the ledger shows 0.993. The money arrived, so the shop must be able to use it.
// The payer's address and the transaction id are left out.
const REAL = { paging_token: "121947070860201985", type: "payment", asset_type: "native", amount: "0.9930000", from: "GCUSTOMER",
  to: "GB5F7SL2FW3KPSDJITW3VDZH4FPQWXGTKQRW47ZJ6E5XLT55RCIX73IZ", created_at: "2026-12-24T23:02:32Z", transaction_successful: true, transaction_hash: "first-real-payment" };
test("a real ledger payment with a mistyped amount is shown, and the cashier can count it", async () => {
  const t = Date.parse(REAL.created_at) - 60_000, s = openShop({ file: ":memory:", wallet: REAL.to, now: () => t });
  const deal = s.addDeal({ title: "Tea", alone: "2", team: "1", size: 2 }), id = s.openOrder({ deal_id: deal });
  const ledger = makeLedger({ shop: s, wallet: REAL.to, base: "http://ledger", log: {}, fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ _embedded: { records: [REAL] } }) }) });
  await ledger.once();
  assert.equal(s.order(id).seats.filter((x) => x.paid).length, 0); // never guessed
  assert.equal(s.state().loose[0].amount, "0.993");
  s.claim({ tx: REAL.transaction_hash, id, seat: 2 });
  assert.equal(s.order(id).seats[1].paid, "0.993");
  assert.equal(s.order(id).seats[1].visit, 1);
  assert.throws(() => s.claim({ tx: REAL.transaction_hash, id, seat: 1 }), /already been used/);
  await ledger.once(); // seeing it again changes nothing
  assert.equal(s.order(id).seats[0].paid, null);
});
test("a payment that is far too small can't be counted", () => {
  const { shop, deal, pay } = setup();
  const id = shop.openOrder({ deal_id: deal });
  pay("74", "GP", { tx: "small" });
  assert.throws(() => shop.claim({ tx: "small", id, seat: 1 }), /too little/);
});

// Found on Dec 24, 2026 in the first run inside Pi Desktop: two payments from earlier in the
// day were offered for an order that had only just been opened.
test("a payment from before an order opened is never offered for it", () => {
  const { c, shop, deal, pay } = setup();
  assert.equal(pay("79", "GP", { tx: "old", at: c.t - 60 * 60_000 }), null);
  const id = shop.openOrder({ deal_id: deal });
  assert.equal(pay("79", "GP", { tx: "older", at: c.t - 30 * 60_000 }), null);
  assert.equal(shop.state().loose.length, 0);
  // Close to an earlier order: still shown, but it can't be counted for a later one.
  assert.equal(pay("79", "GP", { tx: "first" }), null);
  assert.equal(shop.state().loose.length, 1);
  c.t += 5 * 60_000;
  const later = shop.openOrder({ deal_id: deal });
  assert.ok(shop.state().loose[0].at < shop.order(later).opened_at);
  assert.throws(() => shop.claim({ tx: "first", id: later, seat: 1 }), /before this order started/);
  shop.claim({ tx: "first", id, seat: 1 });
  assert.equal(shop.order(id).seats[0].paid, "79");
});
