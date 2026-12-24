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

// The amount says who paid, and a person has to type it. So it stays short: 79.99, 79.98
// rather than 79.9963 (in our first real payment, a four-decimal amount came out wrong).
// Always under the price, never over, and at most 1% under.
export function* amountsFor(price) {
  const p = toUnits(price);
  let step = UNIT * 1000n;                       // start big, then find the shortest step
  while (step > 1n && step * 1000n > p) step /= 10n; // that is at most a thousandth of the price
  for (let i = 1n; i <= 9n; i++) if (i * step < p) yield fromUnits(p - i * step);
  for (; step > 1n; ) { step /= 10n; for (let i = 1n; i <= 99n; i++) if (i % 10n && i * step < p) yield fromUnits(p - i * step); }
}
export function pickExact(price, taken) {
  for (const a of amountsFor(price)) if (!taken.has(a)) return a;
  throw new Error("Too many payments are waiting. Finish or cancel some first");
}
