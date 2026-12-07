// Landing page: live numbers from the chain, honest placeholders before deploy.
import { NET, DEPLOYED, TOKEN, NO_GUARDIAN, SUPABASE } from "./config.js";
import { ethers, provider, read, eth, short, link, logsSince } from "./chain.js";

const $ = (id) => document.getElementById(id);
const CURVES = ["secp160r1", "secp192r1", "secp224r1"];

document.getElementById("heroScan")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const a = e.target.addr.value.trim();
  location.href = "app.html" + (a ? "?addr=" + encodeURIComponent(a) : "") + "#scan";
});

// hero CA box: static TOKEN.ca, else Supabase site_config.token_ca (re-checked every 20 s until it is set)
(function caBox() {
  const code = $("caAddr"), btn = $("caCopy");
  if (!code) return;
  const isAddr = (v) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);
  let shown = null;
  const show = (ca) => {
    if (!isAddr(ca) || ca === shown) return;
    shown = ca;
    code.textContent = ca; code.title = ca; code.classList.add("set"); btn.disabled = false;
  };
  btn.onclick = async () => {
    if (!shown) return;
    try { await navigator.clipboard.writeText(shown); } catch { const r = document.createRange(); r.selectNodeContents(code); getSelection().removeAllRanges(); getSelection().addRange(r); document.execCommand("copy"); }
    btn.classList.add("ok"); btn.querySelector("span").textContent = "Copied";
    setTimeout(() => { btn.classList.remove("ok"); btn.querySelector("span").textContent = "Copy"; }, 1600);
  };
  if (isAddr(TOKEN.ca)) return show(TOKEN.ca);
  if (!SUPABASE.url || !SUPABASE.key) return;
  const url = `${SUPABASE.url.replace(/\/$/, "")}/rest/v1/site_config?key=eq.token_ca&select=value`;
  async function poll() {
    try {
      const r = await fetch(url, { headers: { apikey: SUPABASE.key }, cache: "no-store" });
      if (r.ok) show((await r.json())[0]?.value);
    } catch { /* offline: keep "Coming soon" */ }
    if (!shown) setTimeout(poll, 20000);
  }
  poll();
})();

async function block() {
  try { $("blk").textContent = "#" + (await provider.getBlockNumber()).toLocaleString("en-US"); } catch { $("blk").textContent = "offline"; }
}
block(); setInterval(block, 4000);

async function load() {
  if (!DEPLOYED) {
    $("lvAlarm").textContent = "Pre-launch"; $("lvAlarm").classList.add("na");
    $("navAlarmTxt").textContent = "PRE-LAUNCH";
    return;
  }
  const [tripped, thr, total, tiers, guardian] = await Promise.all([
    read.alarm.tripped(), read.alarm.thresholdTier(), read.alarm.totalBounty(),
    Promise.all([0, 1, 2].map((t) => read.alarm.getTier(t))), read.alarm.guardian(),
  ]);
  $("lvAlarm").textContent = tripped ? "Tripped" : "Armed";
  $("navAlarmTxt").textContent = tripped ? "ALARM · TRIPPED" : "ALARM · ARMED";
  if (tripped) { $("lvDot").classList.add("red"); document.querySelector("#navAlarm .dot").classList.add("red"); }
  $("lvThr").textContent = CURVES[Number(thr)];
  $("lvPool").innerHTML = `${eth(total)}<small>ETH</small>`; $("lvPool").classList.remove("na");
  tiers.forEach((t, i) => { $("ld" + i).textContent = `${CURVES[i]} · ${t.broken ? "broken" : eth(t.bounty) + " ETH"}`; });
  try {
    const logs = await logsSince(NET.contracts.registry, NET.deployBlock || 0, ethersTopic);
    $("lvReg").textContent = new Set(logs.map((l) => l.topics[1])).size.toLocaleString("en-US"); $("lvReg").classList.remove("na");
  } catch { /* RPC may cap log ranges */ }
  const map = { ...NET.contracts, guardian: guardian.toLowerCase() === NO_GUARDIAN ? null : guardian };
  if (!map.guardian) document.querySelectorAll('[data-addr="guardian"]').forEach((el) => (el.textContent = "none"));
  document.querySelectorAll("[data-addr]").forEach((el) => {
    const a = map[el.dataset.addr];
    if (a) el.innerHTML = `<a href="${link("address", a)}" target="_blank" rel="noopener">${short(a)}</a>`;
  });
  $("netNote").textContent = `${NET.name} · live.`;
}
const ethersTopic = ethers.id("Committed(address,bytes32,uint256,address)");
load().catch((e) => console.warn("live data:", e.message));
