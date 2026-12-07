// Alarm seed from a future Ethereum L1 block, chosen in public before it exists.
//   node scripts/l1-seed.js plan [hours]   → current L1 block, and the block N about <hours> ahead (default 36) with its ETA
//   node scripts/l1-seed.js <N>            → once block N exists: its hash, seed = keccak256(hash), and the three points
// L1_RPC overrides the Ethereum RPC (default: a public endpoint).
const https = require("https");
const { ethers } = require("ethers");
const { derive } = require("./alarm-points");

const RPCS = [process.env.L1_RPC, "https://ethereum-rpc.publicnode.com", "https://eth.llamarpc.com", "https://cloudflare-eth.com"].filter(Boolean);

function post(url, body) {
  return new Promise((res, rej) => {
    const u = new URL(url);
    const req = https.request({ host: u.hostname, path: u.pathname + u.search, method: "POST", headers: { "content-type": "application/json" }, timeout: 15000 }, (r) => {
      let s = ""; r.on("data", (d) => (s += d)); r.on("end", () => { try { res(JSON.parse(s)); } catch (e) { rej(new Error(`${u.hostname}: ${s.slice(0, 120)}`)); } });
    });
    req.on("error", rej); req.on("timeout", () => req.destroy(new Error("timeout"))); req.end(JSON.stringify(body));
  });
}
async function rpc(method, params) {
  let last;
  for (const url of RPCS) {
    try { const j = await post(url, { jsonrpc: "2.0", id: 1, method, params }); if (j.error) throw new Error(j.error.message); return j.result; }
    catch (e) { last = e; }
  }
  throw last;
}

async function main() {
  const arg = process.argv[2];
  if (!arg || arg === "plan") {
    const hours = Number(process.argv[3] || 36);
    const head = await rpc("eth_getBlockByNumber", ["latest", false]);
    const n = Number(head.number), t = Number(head.timestamp);
    const N = n + Math.round((hours * 3600) / 12);
    console.log(`L1 head ${n} at ${new Date(t * 1000).toISOString()}`);
    console.log(`Proposed N = ${N} · ETA ≈ ${new Date((t + (N - n) * 12) * 1000).toISOString()} (12 s slots; missed slots make it a little later)`);
    console.log(`Announce: seed = keccak256(blockhash of Ethereum block ${N}) · https://etherscan.io/block/${N}`);
    return;
  }
  const N = Number(arg);
  const b = await rpc("eth_getBlockByNumber", [ethers.toQuantity(N), false]);
  if (!b) { console.log(`Block ${N} does not exist yet.`); process.exit(2); }
  const head = Number((await rpc("eth_getBlockByNumber", ["finalized", false])).number);
  const seed = ethers.keccak256(b.hash);
  console.log(`block ${N} · hash ${b.hash} · ${new Date(Number(b.timestamp) * 1000).toISOString()} · ${head >= N ? "FINALIZED" : "not finalized yet: wait (~13 min) before deploying"}`);
  console.log(`ALARM_SEED=${seed}`);
  for (const p of derive(seed)) console.log(`tier ${p.tier} ${p.curve} counter ${p.counter} Qx ${p.qx}`);
}
main().catch((e) => { console.error(e.message || e); process.exit(1); });
