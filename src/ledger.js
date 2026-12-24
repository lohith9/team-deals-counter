// Reads payments to the shop's wallet from Pi's public ledger. Read-only: it can't move Pi,
// and it only ever needs the public address. It reads only while someone may still pay.
export const NETWORKS = { mainnet: "https://api.mainnet.minepi.com", testnet: "https://api.testnet.minepi.com" };
export const isAddress = (s) => typeof s === "string" && /^G[A-Z2-7]{55}$/.test(s);

export function makeLedger({ shop, wallet, base, every = 3000, log = console, fetchFn = fetch }) {
  const status = { state: "idle", ok_at: null };
  let timer = null, wait = every, stopped = false;
  const key = `cursor:${base}:${wallet}`;

  function take(r) {
    if (r.type !== "payment" || r.asset_type !== "native" || r.to !== wallet || r.transaction_successful === false) return;
    if (r.from === wallet) return;
    shop.payment({ tx: r.transaction_hash, amount: r.amount, from: r.from, at: Date.parse(r.created_at) });
  }
  async function read(query) {
    const r = await fetchFn(`${base}/accounts/${wallet}/payments?${query}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 404) return []; // a wallet nobody has paid yet
    if (!r.ok) throw new Error(`ledger answered ${r.status}`);
    return (await r.json())?._embedded?.records || [];
  }
  async function once() {
    let cursor = shop.get(key);
    if (!cursor) { // first time: only the newest page matters, older payments can't be for an order
      const recent = (await read("order=desc&limit=50")).reverse();
      recent.forEach(take); cursor = recent.at(-1)?.paging_token;
      if (cursor) shop.put(key, cursor);
      return;
    }
    for (let page = 0; page < 20; page++) {
      const rows = await read(`order=asc&limit=100&cursor=${encodeURIComponent(cursor)}`);
      for (const r of rows) { take(r); cursor = r.paging_token; }
      if (rows.length) shop.put(key, cursor);
      if (rows.length < 100) break;
    }
  }
  async function tick() {
    if (stopped) return;
    try {
      shop.tidy();
      if (shop.listening()) { await once(); status.state = "ok"; status.ok_at = Date.now(); } else if (status.state !== "down") status.state = "idle";
      wait = every;
    } catch (e) {
      status.state = "down"; wait = Math.min(wait * 2, 30_000);
      log.warn?.(`[ledger] ${e.message}; trying again in ${wait / 1000}s`);
    }
    if (!stopped) timer = setTimeout(tick, wait);
  }
  return { status, once, start: () => { tick(); }, nudge: () => { if (timer && status.state !== "down") { clearTimeout(timer); timer = setTimeout(tick, 200); } }, stop: () => { stopped = true; clearTimeout(timer); } };
}
