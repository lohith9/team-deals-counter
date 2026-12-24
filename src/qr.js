// A small QR code encoder (byte mode, error correction M, versions 1-10) so the app needs
// no outside package. Checked in the tests by decoding what it draws.
const EC = { // version: [ec codewords per block, [blocks, data codewords]...] for level M
  1: [10, [1, 16]], 2: [16, [1, 28]], 3: [26, [1, 44]], 4: [18, [2, 32]], 5: [24, [2, 43]], 6: [16, [4, 27]],
  7: [18, [4, 31]], 8: [22, [2, 38], [2, 39]], 9: [22, [3, 36], [2, 37]], 10: [26, [4, 43], [1, 44]],
};
const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function remainder(data, n) {
  let g = [1];
  for (let i = 0; i < n; i++) { const next = new Array(g.length + 1).fill(0); g.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= mul(c, EXP[i]); }); g = next; }
  const r = [...data, ...new Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) if (r[i]) { const f = r[i]; g.forEach((c, j) => { r[i + j] ^= mul(c, f); }); }
  return r.slice(data.length);
}
const bch = (v, poly, bits) => { let d = v << bits; const top = 31 - Math.clz32(poly); while (d && 31 - Math.clz32(d) >= top) d ^= poly << (31 - Math.clz32(d) - top); return (v << bits) | d; };

export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  let v = 1, cap;
  for (; v <= 10; v++) { cap = EC[v].slice(1).reduce((n, [b, d]) => n + b * d, 0); if (bytes.length + (v < 10 ? 2 : 3) <= cap) break; }
  if (v > 10) throw new Error("Too long for a QR code");
  const bits = []; const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8)); put(0, Math.min(4, cap * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let p = 0xec; data.length < cap; p ^= 0xec ^ 0x11) data.push(p);
  const [ecn, ...groups] = EC[v], blocks = []; let at = 0;
  for (const [n, d] of groups) for (let i = 0; i < n; i++) { blocks.push(data.slice(at, at + d)); at += d; }
  const ecs = blocks.map((b) => remainder(b, ecn)), out = [];
  for (let i = 0; i < Math.max(...blocks.map((b) => b.length)); i++) for (const b of blocks) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < ecn; i++) for (const e of ecs) out.push(e[i]);

  const size = 17 + 4 * v, m = Array.from({ length: size }, () => new Array(size).fill(null));
  const set = (r, c, x) => { if (r >= 0 && c >= 0 && r < size && c < size) m[r][c] = x ? 1 : 0; };
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]])
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) set(r0 + r, c0 + c, r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6 || (r > 1 && r < 5 && c > 1 && c < 5)));
  for (const r0 of ALIGN[v]) for (const c0 of ALIGN[v]) if (m[r0][c0] === null) for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(r0 + r, c0 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  for (let i = 8; i < size - 8; i++) { if (m[6][i] === null) set(6, i, i % 2 === 0); if (m[i][6] === null) set(i, 6, i % 2 === 0); }
  const fmtCells = [];
  for (let i = 0; i < 15; i++) {
    const a = i < 6 ? [i, 8] : i < 8 ? [i + 1, 8] : [size - 15 + i, 8];
    const b = i < 8 ? [8, size - 1 - i] : i < 9 ? [8, 15 - i] : [8, 14 - i];
    fmtCells.push([a, b]); m[a[0]][a[1]] = 0; m[b[0]][b[1]] = 0;
  }
  m[size - 8][8] = 1;
  if (v >= 7) { const info = bch(v, 0x1f25, 12); for (let i = 0; i < 18; i++) { const b = (info >> i) & 1; m[Math.floor(i / 3)][(i % 3) + size - 11] = b; m[(i % 3) + size - 11][Math.floor(i / 3)] = b; } }
  const free = [];
  for (let c = size - 1, up = true; c > 0; c -= 2, up = !up) { if (c === 6) c--; for (let k = 0; k < size; k++) { const r = up ? size - 1 - k : k; for (const cc of [c, c - 1]) if (m[r][cc] === null) free.push([r, cc]); } }
  const stream = out.flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >> i) & 1));
  const MASK = [(r, c) => (r + c) % 2, (r) => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2,
    (r, c) => ((r * c) % 2) + ((r * c) % 3), (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2];
  let best = null, low = Infinity;
  for (let k = 0; k < 8; k++) {
    const q = m.map((r) => [...r]);
    free.forEach(([r, c], i) => { q[r][c] = (stream[i] || 0) ^ (MASK[k](r, c) === 0 ? 1 : 0); });
    const f = bch(k, 0x537, 10) ^ 0x5412; // level M is 00, so the format value is just the mask
    fmtCells.forEach(([a, b], i) => { const x = (f >> i) & 1; q[a[0]][a[1]] = x; q[b[0]][b[1]] = x; });
    const s = penalty(q); if (s < low) { low = s; best = q; }
  }
  return best;
}
function penalty(q) {
  const n = q.length; let s = 0, dark = 0;
  for (const g of [(r, c) => q[r][c], (r, c) => q[c][r]]) for (let r = 0; r < n; r++) {
    let run = 1, line = "" + g(r, 0);
    for (let c = 1; c < n; c++) { line += g(r, c); if (g(r, c) === g(r, c - 1)) { run++; if (run === 5) s += 3; else if (run > 5) s++; } else run = 1; }
    for (const p of ["10111010000", "00001011101"]) for (let i = line.indexOf(p); i >= 0; i = line.indexOf(p, i + 1)) s += 40;
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) { dark += q[r][c]; if (r && c && q[r][c] === q[r - 1][c] && q[r][c] === q[r][c - 1] && q[r][c] === q[r - 1][c - 1]) s += 3; }
  return s + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}
export function qrSvg(text) {
  const q = qrMatrix(text), n = q.length; let d = "";
  q.forEach((row, r) => row.forEach((x, c) => { if (x) d += `M${c + 4} ${r + 4}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 8} ${n + 8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
