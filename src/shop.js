// Everything the counter knows: deals, orders, seats and returning wallets.
// One file on the shop's own computer. No accounts, no names, no phone numbers.
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import { toUnits, fromUnits, pickExact } from "./amounts.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const PAY_WINDOW = 15 * MIN;   // two people at the counter
export const HOLD_WINDOW = 24 * HOUR; // one paid, waiting for a second person
const STAMPS = 10;

export class Refuse extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const no = (msg, status) => { throw new Refuse(msg, status); };
// The ledger gives whole seconds, so compare with the second the order opened in.
const second = (t) => Math.floor(t / 1000) * 1000;
const text = (v, max, what) => {
  const s = String(v ?? "").normalize("NFKC").replace(/[\p{C}]/gu, " ").replace(/\s+/g, " ").trim();
  if (!s) no(`${what} is missing`);
  if (s.length > max) no(`${what} is too long (${max} letters at most)`);
  return s;
};

export function openShop({ file, wallet = "", now = Date.now }) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS deals (id INTEGER PRIMARY KEY, title TEXT NOT NULL, alone TEXT NOT NULL, team TEXT NOT NULL,
      size INTEGER NOT NULL, live INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY, number INTEGER NOT NULL, deal_id INTEGER NOT NULL REFERENCES deals(id),
      title TEXT NOT NULL, alone TEXT NOT NULL, team TEXT NOT NULL, size INTEGER NOT NULL, practice INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open', seat_code TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, paid_at INTEGER, given_at INTEGER);
    -- One row per payment we are waiting for. A seat has one, plus a top-up if it finishes alone.
    CREATE TABLE IF NOT EXISTS dues (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), seat INTEGER NOT NULL,
      kind TEXT NOT NULL, amount TEXT NOT NULL, live INTEGER NOT NULL DEFAULT 1, paid_at INTEGER, tx TEXT UNIQUE, payer TEXT, visit INTEGER);
    CREATE TABLE IF NOT EXISTS loose (tx TEXT PRIMARY KEY, amount TEXT NOT NULL, at INTEGER NOT NULL, payer TEXT);
    CREATE INDEX IF NOT EXISTS dues_payer ON dues(payer);`);
  const q = (s) => db.prepare(s);
  const get = (k) => q(`SELECT v FROM kv WHERE k = ?`).get(k)?.v;
  const put = (k, v) => q(`INSERT INTO kv VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run(k, String(v));
  const tx = (fn) => { db.exec("BEGIN IMMEDIATE"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } };
  if (!get("salt")) put("salt", crypto.randomBytes(32).toString("hex"));
  // A returning wallet is recognised by a keyed fingerprint made on this computer. The address
  // itself is never stored, and the fingerprint means nothing outside this shop.
  const fingerprint = (address) => crypto.createHmac("sha256", get("salt")).update(address).digest("hex").slice(0, 24);

  function addDeal(b) {
    const title = text(b.title, 60, "What people get");
    let alone, team;
    try { alone = toUnits(b.alone); team = toUnits(b.team); } catch (e) { no(e.message); }
    if (team <= 0n) no("The team price must be more than 0");
    if (team >= alone) no("The team price must be lower than the price alone");
    const size = Number(b.size);
    if (![2, 3, 4, 5].includes(size)) no("A team is 2 to 5 people");
    if (q(`SELECT COUNT(*) AS n FROM deals WHERE live = 1`).get().n >= 12) no("12 deals is the most the screen can show. Remove one first");
    return Number(q(`INSERT INTO deals (title, alone, team, size, created_at) VALUES (?, ?, ?, ?, ?)`).run(title, fromUnits(alone), fromUnits(team), size, now()).lastInsertRowid);
  }
  const removeDeal = (id) => { if (!q(`UPDATE deals SET live = 0 WHERE id = ? AND live = 1`).run(Number(id)).changes) no("That deal is already gone", 404); };

  // Amounts that can't be reused yet: still waiting, or finished within the hour (someone may pay late).
  const taken = () => new Set(q(`SELECT d.amount FROM dues d JOIN orders o ON o.id = d.order_id WHERE o.expires_at > ? OR d.paid_at > ?`)
    .all(now() - HOUR, now() - HOUR).map((r) => r.amount));
  const addDue = (orderId, seat, kind, price) => {
    let amount; try { amount = pickExact(price, taken()); } catch (e) { no(e.message, 503); }
    q(`INSERT INTO dues (order_id, seat, kind, amount) VALUES (?, ?, ?, ?)`).run(orderId, seat, kind, amount);
  };

  function openOrder({ deal_id, alone = false, practice = false, example = false }) {
    if (example) { // a built-in deal, so anyone can try the counter before setting anything up
      practice = true; alone = false;
      deal_id = get("example") || Number(q(`INSERT INTO deals (title, alone, team, size, live, created_at) VALUES ('2 coffees and 2 samosas', '100', '80', 2, 0, ?)`).run(now()).lastInsertRowid);
      put("example", deal_id);
    }
    const d = q(`SELECT * FROM deals WHERE id = ? AND (live = 1 OR ?)`).get(Number(deal_id), example ? 1 : 0) || no("That deal is gone", 404);
    if (!practice && !wallet) no("Add the shop's Pi wallet address in the SoloHost settings first. Until then, use practice");
    return tx(() => {
      const n = q(`SELECT COALESCE(MAX(number), 0) AS n FROM orders WHERE created_at > ?`).get(now() - 12 * HOUR).n + 1;
      const size = alone ? 1 : d.size;
      const id = Number(q(`INSERT INTO orders (number, deal_id, title, alone, team, size, practice, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(n, d.id, d.title, d.alone, d.team, size, practice ? 1 : 0, now(), now() + PAY_WINDOW).lastInsertRowid);
      for (let s = 1; s <= size; s++) addDue(id, s, alone ? "alone" : "team", alone ? d.alone : d.team);
      return id;
    });
  }
  const orderRow = (id) => q(`SELECT * FROM orders WHERE id = ?`).get(Number(id)) || no("That order isn't here", 404);
  const waiting = (o) => { if (!["open", "held"].includes(o.status)) no("This order is already finished", 409); return o; };
  const liveDues = (id) => q(`SELECT * FROM dues WHERE order_id = ? AND live = 1 ORDER BY seat, id`).all(id);

  // One person paid and the other isn't here. Keep the empty seat for a day under a short code.
  function hold(id) {
    const o = waiting(orderRow(id)), dues = liveDues(o.id);
    if (o.size === 1) no("A single order has no seat to keep");
    if (!dues.some((d) => d.paid_at)) no("Nobody has paid yet, so there's no seat to keep. Cancel it instead");
    const LETTERS = "ACDEFGHJKMNPQRTUVWXY34679";
    let code; do code = Array.from({ length: 4 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join("");
    while (q(`SELECT 1 FROM orders WHERE seat_code = ? AND status = 'held'`).get(code));
    q(`UPDATE orders SET status = 'held', seat_code = COALESCE(seat_code, ?), expires_at = ? WHERE id = ?`).run(code, now() + HOLD_WINDOW, o.id);
    return q(`SELECT seat_code FROM orders WHERE id = ?`).get(o.id).seat_code;
  }
  // Don't want to wait: whoever paid adds the difference and takes the item at the price alone.
  function finishAlone(id) {
    const o = waiting(orderRow(id));
    return tx(() => {
      const dues = liveDues(o.id), paid = dues.filter((d) => d.paid_at);
      if (!paid.length) no("Nobody has paid yet. Start a new order for one person instead");
      if (dues.some((d) => d.kind === "topup")) no("They have already been asked for the difference", 409);
      q(`UPDATE dues SET live = 0 WHERE order_id = ? AND paid_at IS NULL`).run(o.id);
      const diff = fromUnits(toUnits(o.alone) - toUnits(o.team));
      for (const d of paid) addDue(o.id, d.seat, "topup", diff);
      q(`UPDATE orders SET status = 'open', expires_at = ? WHERE id = ?`).run(now() + PAY_WINDOW, o.id);
    });
  }
  function cancel(id) {
    const o = waiting(orderRow(id));
    const paid = liveDues(o.id).filter((d) => d.paid_at);
    q(`UPDATE orders SET status = 'cancelled' WHERE id = ?`).run(o.id);
    return { give_back: paid.length ? fromUnits(paid.reduce((s, d) => s + toUnits(d.amount), 0n)) : null };
  }
  function given(id) {
    const o = orderRow(id);
    if (o.status !== "paid") no("Wait for every payment before you hand it over", 409);
    q(`UPDATE orders SET status = 'given', given_at = ? WHERE id = ?`).run(now(), o.id);
  }

  // A payment reached the shop's wallet. Returns what it was for, or null.
  function payment({ tx: hash, amount, from, at }, { practiceOrder = null } = {}) {
    let amt; try { amt = fromUnits(toUnits(amount)); } catch { return null; }
    return tx(() => {
      if (q(`SELECT 1 FROM dues WHERE tx = ?`).get(hash) || q(`SELECT 1 FROM loose WHERE tx = ?`).get(hash)) return null;
      const hit = q(`SELECT d.*, o.practice, o.created_at AS opened, o.expires_at FROM dues d JOIN orders o ON o.id = d.order_id
                     WHERE d.live = 1 AND d.paid_at IS NULL AND d.amount = ? AND o.status IN ('open', 'held')`).all(amt)
        .find((d) => (practiceOrder ? d.order_id === practiceOrder : !d.practice) && at >= second(d.opened) && at <= d.expires_at + 2 * MIN);
      if (!hit) {
        const smallest = q(`SELECT MIN(CAST(d.amount AS REAL)) AS n FROM dues d JOIN orders o ON o.id = d.order_id
                            WHERE o.practice = 0 AND o.created_at > ? AND o.created_at < ?`).get(now() - DAY, second(at) + 1000).n; // ignore dust, strangers' tests and anything sent before the first order
        if (!practiceOrder && smallest && Number(amt) >= smallest * 0.9) q(`INSERT INTO loose (tx, amount, at, payer) VALUES (?, ?, ?, ?)`).run(hash, amt, at, fingerprint(from));
        return null;
      }
      return fill(hit, { hash, at, payer: fingerprint(from) });
    });
  }
  function fill(hit, { hash, at, payer, amount = hit.amount }) {
      // A visit is a day this wallet paid here. Practice never counts.
      const day = (t) => Math.floor(t / DAY);
      const days = new Set(q(`SELECT d.paid_at FROM dues d JOIN orders o ON o.id = d.order_id WHERE d.payer = ? AND o.practice = 0 AND o.status != 'cancelled'`).all(payer).map((r) => day(r.paid_at)));
      days.add(day(at));
      q(`UPDATE dues SET paid_at = ?, tx = ?, payer = ?, visit = ?, amount = ? WHERE id = ?`).run(at, hash, payer, hit.practice ? 1 : days.size, amount, hit.id);
      if (liveDues(hit.order_id).every((d) => d.paid_at)) q(`UPDATE orders SET status = 'paid', paid_at = ? WHERE id = ?`).run(at, hit.order_id);
      return { order_id: hit.order_id, seat: hit.seat };
  }
  // Someone typed a slightly wrong amount. The money did arrive, so the cashier can say whose it
  // is. The app never guesses, and a payment more than 5% short has to be sorted out in person.
  function claim({ tx: hash, id, seat }) {
    const o = waiting(orderRow(id));
    if (o.practice) no("Practice orders can't use a real payment");
    return tx(() => {
      const l = q(`SELECT * FROM loose WHERE tx = ?`).get(String(hash)) || no("That payment has already been used", 409);
      const due = liveDues(o.id).find((d) => d.seat === Number(seat) && !d.paid_at) || no("That person has already paid", 409);
      if (l.at < second(o.created_at)) no("That payment arrived before this order started, so it can't be for it", 409);
      if (toUnits(l.amount) * 100n < toUnits(due.amount) * 95n) no(`${l.amount} π is too little. Ask for the rest, or send it back`);
      q(`DELETE FROM loose WHERE tx = ?`).run(l.tx);
      return fill({ ...due, practice: 0 }, { hash: l.tx, at: l.at, payer: l.payer, amount: l.amount });
    });
  }

  // Unpaid orders close by themselves. If someone had paid, the shop must see it, so it stays.
  function tidy() {
    for (const o of q(`SELECT * FROM orders WHERE status IN ('open', 'held') AND expires_at < ?`).all(now())) {
      const paid = liveDues(o.id).some((d) => d.paid_at);
      if (!paid) q(`UPDATE orders SET status = 'expired' WHERE id = ?`).run(o.id);
      else if (o.status === "open") hold(o.id);
      else q(`UPDATE orders SET status = 'unfilled' WHERE id = ?`).run(o.id);
    }
    q(`DELETE FROM loose WHERE at < ?`).run(now() - DAY);
  }
  const settle = (id) => { if (!q(`UPDATE orders SET status = 'cancelled' WHERE id = ? AND status = 'unfilled'`).run(Number(id)).changes) no("Nothing to settle", 409); };

  function view(o) {
    const dues = liveDues(o.id), seats = [];
    for (const d of dues) {
      const s = seats[d.seat - 1] || (seats[d.seat - 1] = { seat: d.seat, paid: null, due: null, visit: null });
      if (d.paid_at) { s.paid = fromUnits((s.paid ? toUnits(s.paid) : 0n) + toUnits(d.amount)); s.visit = d.visit; s.payer = d.payer; } else s.due = d.amount;
    }
    const list = seats.filter(Boolean);
    const payers = list.map((s) => s.payer).filter(Boolean);
    return { id: o.id, number: o.number, title: o.title, alone: o.alone, team: o.team, size: o.size, status: o.status, practice: !!o.practice,
      seat_code: o.status === "held" ? o.seat_code : null, opened_at: second(o.created_at), expires_at: o.expires_at, paid_at: o.paid_at,
      same_wallet: new Set(payers).size < payers.length,
      seats: list.map(({ payer, ...s }) => ({ ...s, reward: !!s.visit && !o.practice && s.visit % STAMPS === 0 })) };
  }
  function state() {
    const t = now(), one = (s, ...a) => q(s).get(...a).n;
    const real = `FROM orders o WHERE o.practice = 0 AND o.status IN ('paid', 'given')`;
    const people = q(`SELECT d.payer, COUNT(DISTINCT d.paid_at / ${DAY}) AS days FROM dues d JOIN orders o ON o.id = d.order_id
                      WHERE d.payer IS NOT NULL AND o.practice = 0 AND o.status IN ('paid', 'given') GROUP BY d.payer`).all();
    return {
      deals: q(`SELECT id, title, alone, team, size FROM deals WHERE live = 1 ORDER BY id`).all(),
      orders: q(`SELECT * FROM orders WHERE status IN ('open', 'held', 'paid', 'unfilled') OR (status = 'given' AND given_at > ?) ORDER BY id DESC LIMIT 30`).all(t - 10 * MIN).map(view),
      loose: q(`SELECT tx, amount, at FROM loose WHERE at > ? ORDER BY at DESC LIMIT 5`).all(t - HOUR),
      reward: get("reward") || "", stamps: STAMPS,
      stats: { orders: one(`SELECT COUNT(*) AS n ${real}`), teams: one(`SELECT COUNT(*) AS n ${real} AND o.size > 1`), people: people.length,
        came_back: people.filter((p) => p.days > 1).length, today: one(`SELECT COUNT(*) AS n ${real} AND o.paid_at > ?`, t - DAY) },
    };
  }
  const setReward = (v) => put("reward", String(v ?? "").trim() ? text(v, 40, "The reward") : "");

  function csv() {
    const cell = (v) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    const rows = q(`SELECT o.number, o.title, o.size, d.seat, d.amount, d.paid_at, d.tx, d.visit, o.status FROM dues d JOIN orders o ON o.id = d.order_id
                    WHERE d.paid_at IS NOT NULL AND o.practice = 0 ORDER BY d.paid_at`).all();
    return "\ufeff" + [["paid_at_utc", "order", "item", "team_size", "seat", "pi_received", "customer_visit", "order_status", "transaction_id"],
      ...rows.map((r) => [new Date(r.paid_at).toISOString(), r.number, r.title, r.size, r.seat, r.amount, r.visit, r.status, r.tx])].map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
  }
  // Is there anything a real payment could still settle?
  const listening = () => !!q(`SELECT 1 FROM orders WHERE practice = 0 AND (status IN ('open', 'held') OR expires_at > ?) LIMIT 1`).get(now() - 10 * MIN);
  return { addDeal, removeDeal, openOrder, hold, finishAlone, cancel, given, settle, payment, claim, tidy, state, setReward, csv, listening, order: (id) => view(orderRow(id)), get, put, close: () => db.close() };
}
