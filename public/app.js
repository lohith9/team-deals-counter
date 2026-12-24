const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
let S = null, picked = null, ownerKey = "", drawn = {};

function toast(msg, ms = 4000) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms); }
async function api(path, body) {
  const r = await fetch(path, { method: body ? "POST" : "GET", headers: { "X-Team-Deals": "1", "X-Owner": ownerKey, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); if (!r.ok) throw new Error(j.error || "Something went wrong"); return j;
}
async function act(path, body, after) { try { const r = await api(path, body); await load(); after?.(r); } catch (e) { toast(e.message); } }
// Redraw a part only when it changed, so nothing flickers or loses focus.
function put(sel, html, wire) { if (drawn[sel] === html) return; drawn[sel] = html; const el = $(sel); el.innerHTML = html; wire?.(el); }

const left = (t) => { const m = Math.max(0, Math.round((t - S.now) / 60000)); return m >= 90 ? `${Math.round(m / 60)} hours left` : `${Math.max(1, m)} min left`; };
const STATUS = (o) => ({ open: `${o.seats.filter((s) => !s.due).length} of ${o.seats.length} paid`, held: `Seat open, code ${o.seat_code}`, paid: "Paid, hand it over", given: "Handed over", unfilled: "Pay back" })[o.status];

function ring(o) {
  const n = o.seats.length, on = o.seats.filter((s) => !s.due).length, full = on === n, R = 58, C = 2 * Math.PI * R;
  const seats = o.seats.map((s, i) => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / n, x = (70 + R * Math.cos(a)).toFixed(1), y = (70 + R * Math.sin(a)).toFixed(1);
    return `<circle class="seat${s.due ? "" : " on"}" cx="${x}" cy="${y}" r="9"/><text x="${x}" y="${y}">${s.due ? s.seat : "✓"}</text>`; }).join("");
  const mid = full ? `<text class="big" x="70" y="67">#${o.number}</text><text class="sub" x="70" y="86">${n > 1 ? "team price unlocked" : "paid"}</text>`
    : o.practice || !S.wallet ? `<text class="big" x="70" y="67">${on}/${n}</text><text class="sub" x="70" y="86">${o.practice ? "a QR code goes here" : "paid"}</text>`
    : `<image href="/api/wallet.svg" x="34" y="34" width="72" height="72"/>`;
  return `<svg class="ring${full ? " full" : ""}" viewBox="0 0 140 140" role="img" aria-label="${full ? "Everyone has paid" : `${on} of ${n} have paid. The code in the middle is the shop's wallet address`}">
    <circle class="track" cx="70" cy="70" r="${R}"/><circle class="fill" cx="70" cy="70" r="${R}" stroke-dasharray="${((C * on) / n).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 70 70)"/>${seats}${mid}</svg>`;
}
const visit = (s, o) => { if (!s.visit || o.practice) return ""; const k = s.visit % S.stamps || S.stamps;
  return s.reward ? `<span class="reward">${s.visit}th visit${S.reward ? `: ${esc(S.reward)}` : ""}</span>` : s.visit > 1 ? `Welcome back, visit ${k} of ${S.stamps}${S.reward ? ` towards ${esc(S.reward)}` : ""}` : "First visit"; };

// Payments that arrived with a slightly wrong amount, next to the seat they are closest to.
const near = (o) => (o.practice || !["open", "held"].includes(o.status) ? [] : S.loose.map((l) => {
  const s = l.at >= o.opened_at && o.seats.filter((x) => x.due && Number(l.amount) >= Number(x.due) * 0.95 && Number(l.amount) <= Number(x.due) * 1.05).sort((a, b) => Math.abs(l.amount - a.due) - Math.abs(l.amount - b.due))[0];
  return s && [l, s]; }).filter(Boolean));
function stage() {
  const o = S.orders.find((x) => x.id === picked);
  if (!o) return put("#stage", `<div class="welcome"><h2>Come as two, both pay less.</h2>
    <p>People at your counter pay from the Pi Wallet they already have. They don't install anything, sign in or open a link.</p>
    <p class="mute">${S.deals.length ? "Pick a deal to start an order. The code to scan and each person's amount show up here." : "Add your first deal under Deals and reward, or see how it works first."}</p>
    <button class="btn${S.deals.length ? " line" : ""}" id="example">Practice with an example</button></div>`,
    () => ($("#example").onclick = () => act("/api/orders", { example: true }, (r) => pick(r.id))));

  const full = ["paid", "given"].includes(o.status), some = o.seats.some((s) => s.paid), topup = o.seats.every((s) => s.paid) && !full;
  const title = o.status === "paid" ? (o.size > 1 && o.seats.length > 1 ? "Team price unlocked" : "Paid") : o.status === "given" ? "Handed over"
    : o.status === "unfilled" ? "Nobody took the second seat" : o.status === "held" ? "The other seat is open" : esc(o.title);
  const how = o.status === "unfilled" ? `Send ${o.seats.filter((s) => s.paid).map((s) => `${s.paid} π`).join(" and ")} back from the shop's wallet, then tap Paid back.`
    : full ? `${esc(o.title)}. ${o.status === "paid" ? (o.practice ? "This is what everyone sees once both payments arrive." : "Every payment has reached the shop's wallet.") : ""}`
    : o.status === "held" ? "Come back with a friend, or let anyone take the seat. Tell the shop this code:"
    : topup ? "Going alone after all: send the difference and it's yours."
    : `Scan with your Pi Wallet, then send ${o.seats.length > 1 ? "<b>exactly your own amount</b>. The last digits tell us who paid" : "exactly this amount"}.`;
  put("#stage", `<div class="${full ? "full" : ""}" style="display:grid;gap:16px">
    <div class="head"><h2>${title}</h2><span class="no">Order ${o.number}</span>
      ${full || o.status !== "open" ? "" : `<p class="mute" style="flex-basis:100%">${o.size > 1 ? `${o.team} π each as a team of ${o.size}, ${o.alone} π alone` : `${o.alone} π`}</p>`}</div>
    <p class="how">${how}</p>
    ${o.status === "held" ? `<div class="seatcode">${esc(o.seat_code)}</div>` : ""}
    <div class="pay"><div>${ring(o)}${o.practice || full || !S.wallet ? "" : `<p class="small mute" style="text-align:center;margin-top:8px">The shop's wallet ends in <b class="mono">${esc(S.wallet.slice(-4))}</b>. Check it in your wallet before you send.</p>`}</div>
      <ul class="seats">${o.seats.map((s) => `<li class="${s.due ? "" : "on"}"><span class="who">${s.due ? s.seat : "✓"}</span>
        <span class="amt">${s.due ? `${esc(s.due)} π` : `${esc(s.paid)} π paid`}</span>
        <span class="small mute">${s.due ? (s.paid ? `already paid ${esc(s.paid)} π, this is the rest` : o.seats.length > 1 ? `Person ${s.seat}` : "") : visit(s, o)}</span></li>`).join("")}</ul></div>
    ${o.same_wallet ? `<p class="small mute">For the cashier: one wallet paid for more than one seat.</p>` : ""}
    ${near(o).map(([l, s]) => `<div class="near"><p><b>${esc(l.amount)} π just arrived</b>, close to ${o.seats.length > 1 ? `person ${s.seat}'s` : "the"} amount. Ask if they sent it.</p><button class="btn" data-claim="${esc(l.tx)}" data-seat="${s.seat}">Yes, count it</button></div>`).join("")}
    <div class="foot">
      ${o.practice && !full && o.seats.some((s) => s.due) ? `<button class="btn" data-a="practice">Pretend person ${o.seats.find((s) => s.due).seat} paid</button>` : ""}
      ${o.status === "paid" ? `<button class="btn" data-a="given">Handed over</button>` : ""}
      ${o.status === "unfilled" ? `<button class="btn" data-a="settle">Paid back</button>` : ""}
      ${o.status === "open" && some && !topup ? `<button class="btn line" data-a="hold">Keep the seat for 24 hours</button>` : ""}
      ${["open", "held"].includes(o.status) && some && !topup ? `<button class="btn line" data-a="alone">Finish alone, pay the difference</button>` : ""}
      ${["open", "held"].includes(o.status) ? `<button class="btn quiet" data-a="cancel">Cancel order</button>` : ""}
      ${full || o.status === "unfilled" ? "" : `<span class="small mute" id="left"></span>`}
      ${o.status === "given" ? `<button class="btn" data-a="next">Next customer</button>` : ""}
    </div></div>`, (el) => { el.querySelectorAll("[data-claim]").forEach((b) => (b.onclick = () => act("/api/orders/claim", { tx: b.dataset.claim, id: o.id, seat: Number(b.dataset.seat) })));
    el.querySelectorAll("[data-a]").forEach((b) => (b.onclick = () => {
      const a = b.dataset.a;
      if (a === "next") return pick(null);
      if (a === "practice") return act("/api/practice/pay", { id: o.id });
      if (a === "given") return act("/api/orders/given", { id: o.id }, () => pick(null));
      if (a === "cancel") return act("/api/orders/cancel", { id: o.id }, (r) => { pick(null); toast(r.give_back && !o.practice ? `Cancelled. Send ${r.give_back} π back from the shop's wallet` : "Order cancelled", r.give_back ? 12000 : 3000); });
      act(`/api/orders/${a}`, { id: o.id }, () => a === "settle" && pick(null));
    })); });
  if ($("#left")) $("#left").textContent = left(o.expires_at);
}
function pick(id) { picked = id; render(); }

function render() {
  if (!S) return;
  if (picked && !S.orders.some((o) => o.id === picked)) picked = null;
  $("#shop").textContent = S.shop; document.title = `${S.shop} · Team Deals`;
  const L = S.ledger.state;
  put("#ledger", !S.wallet ? "" : `<span class="dot ${L === "ok" ? "ok" : L === "down" ? "down" : ""}"></span>${L === "down" ? "Can't reach Pi's ledger" : L === "ok" ? "Reading Pi's ledger" : "Ready"}`);
  const cur = S.orders.find((o) => o.id === picked);
  put("#bars", [...S.problems.map((p) => `<div class="bar bad">${esc(p)}</div>`),
    L === "down" ? `<div class="bar bad">Pi's public ledger isn't answering. Payments still arrive, but this screen can't confirm them, so check the shop's own wallet for now.</div>` : "",
    cur?.practice ? `<div class="bar">Practice. Nothing here is real and nothing is counted.</div>` : S.network === "testnet" ? `<div class="bar">Test version. Send Test Pi only. It has no value.</div>` : "",
    !S.wallet && !S.problems.length ? `<div class="bar">Practice only for now. To take real orders, add the shop's Pi wallet address in the SoloHost settings.</div>` : ""].join(""));
  put("#deals", S.deals.map((d) => `<div class="deal"><h3>${esc(d.title)}</h3><p class="prices"><b>${esc(d.team)} π</b> each for ${d.size}, <span class="mute">${esc(d.alone)} π alone</span></p>
    <div class="row"><button class="btn" data-team="${d.id}">Team of ${d.size}</button><button class="btn line" data-one="${d.id}">One person</button></div></div>`).join("") || `<p class="mute small">No deals yet.</p>`,
    (el) => { const go = (id, alone) => act("/api/orders", { deal_id: id, alone, practice: !S.wallet }, (r) => pick(r.id));
      el.querySelectorAll("[data-team]").forEach((b) => (b.onclick = () => go(Number(b.dataset.team), false))); el.querySelectorAll("[data-one]").forEach((b) => (b.onclick = () => go(Number(b.dataset.one), true))); });
  $("#openbox").hidden = !S.orders.length;
  put("#orders", S.orders.map((o) => `<li><button data-o="${o.id}" aria-current="${o.id === picked}"><span class="num">${o.number}</span><span>${esc(o.title)}${o.practice ? ` <span class="mute small">(practice)</span>` : ""}</span><span class="st ${o.status}">${esc(STATUS(o))}</span></button></li>`).join("")
    + S.loose.map((l) => `<li class="small" style="padding:8px 10px"><b>${esc(l.amount)} π</b> arrived with a different amount. Open the order it's for.</li>`).join(""),
    (el) => el.querySelectorAll("[data-o]").forEach((b) => (b.onclick = () => pick(Number(b.dataset.o)))));
  if (S.loose.length) $("#openbox").hidden = false;
  $("#pinform").hidden = S.owner; $("#managed").hidden = !S.owner;
  put("#dealrm", S.deals.map((d) => `<div class="row" style="justify-content:space-between;margin-top:8px"><span class="small">${esc(d.title)}</span><button class="btn quiet small" data-rm="${d.id}" aria-label="Remove ${esc(d.title)}">Remove</button></div>`).join(""),
    (el) => el.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => act("/api/deals/remove", { id: Number(b.dataset.rm) }))));
  if (document.activeElement !== $("#reward")) $("#reward").value = $("#reward").dataset.dirty ? $("#reward").value : S.reward;
  const st = S.stats, stat = (n, t) => `<div><dt>${t}</dt><dd>${n}</dd></div>`;
  put("#stats", stat(st.today, "orders in 24 hours") + stat(st.teams, "teams so far") + stat(st.people, "different customers") + stat(st.came_back, "came back another day"));
  stage();
}
async function load() { try { S = await api("/api/state"); render(); } catch { toast("This screen lost touch with the app. Trying again", 2500); } }

$("#pinform").onsubmit = async (e) => { e.preventDefault(); try { ownerKey = (await api("/api/owner", { pin: $("#pin").value })).key; $("#pin").value = ""; load(); } catch (x) { toast(x.message); } };
$("#dealform").onsubmit = (e) => { e.preventDefault(); act("/api/deals", { title: $("#title").value, alone: $("#alone").value, team: $("#team").value, size: Number($("#size").value) }, () => { $("#dealform").reset(); toast("Deal added"); }); };
$("#reward").oninput = () => ($("#reward").dataset.dirty = "1");
$("#rewardform").onsubmit = (e) => { e.preventDefault(); act("/api/reward", { reward: $("#reward").value }, () => { delete $("#reward").dataset.dirty; toast("Reward saved"); }); };
const LOOKS = [null, "light", "dark", "contrast"]; let look = 0;
$("#look").onclick = () => { look = (look + 1) % LOOKS.length; LOOKS[look] ? (document.documentElement.dataset.theme = LOOKS[look]) : delete document.documentElement.dataset.theme; toast(["Same as this computer", "Light", "Dark", "High contrast"][look], 1500); };
load(); setInterval(() => { if (!document.hidden) load(); }, 1500);
