// Exact Pi amounts. Pi has 7 decimal places, so money is counted in whole ten-millionths
// (BigInt) and never as a floating-point number.
export const UNIT = 10_000_000n;

export function toUnits(v) {
  const s = String(v ?? "").trim();
  if (!/^\d{1,7}(\.\d{1,7})?$/.test(s)) throw new Error("Prices look like 80 or 2.5");
  const [w, f = ""] = s.split(".");
  return BigInt(w) * UNIT + BigInt((f + "0000000").slice(0, 7));
}
export function fromUnits(u) {
  const f = (u % UNIT).toString().padStart(7, "0").replace(/0+$/, "");
  return `${u / UNIT}${f ? `.${f}` : ""}`;
}

// The amount says who paid. Each open seat gets its own amount, a few ten-thousandths of a
// Pi under the price, never over. Prices under 1 Pi use much smaller steps.
export function exactFor(price, step) {
  const p = toUnits(price);
  const off = BigInt(step) * (p >= UNIT ? 1000n : 1n);
  return fromUnits(off < p ? p - off : p);
}
export function pickExact(price, taken, randomInt) {
  for (const max of [99, 999, 9999]) {
    const free = [];
    for (let i = 1; i <= max; i++) { const a = exactFor(price, i); if (!taken.has(a)) free.push(a); }
    if (free.length) return free[randomInt(free.length)];
  }
  throw new Error("Too many payments are waiting. Finish or cancel some first");
}
