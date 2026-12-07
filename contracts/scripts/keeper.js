// Keeper: waits for the Alarm, then flips every installed account in batches.
//   npx hardhat run scripts/keeper.js --network testnet|mainnet
// For 24/7 use, start it with scripts/run-keeper.ps1 (restarts it if it ever exits).
//
// Env:
//   POLL_MS      poll interval while waiting (default 60000)
//   BATCH        accounts per flipForMany (default 80)
//   LOG_CHUNK    blocks per eth_getLogs call (default 20000)
//   DRY_RUN=1    log what would be flipped, send nothing
//   ONCE=1       one pass, then exit
//   MIN_BALANCE  warn when the keeper's ETH drops below this (default 0.005)
//   TG_BOT_TOKEN, TG_CHAT_ID   optional Telegram alerts (start, trip, flips, errors, low balance, daily heartbeat)
//
// Anyone may run this; flipForMany is permissionless once the alarm has tripped. The keeper wallet only pays gas.
const fs = require("fs");
const path = require("path");
const https = require("https");
const { ethers } = require("hardhat");

const POLL = Number(process.env.POLL_MS ?? 60000);
const BATCH = Number(process.env.BATCH ?? 80);
const CHUNK = Number(process.env.LOG_CHUNK ?? 20000);
const DRY = process.env.DRY_RUN === "1";
const ONCE = process.env.ONCE === "1";
const MIN_BAL = ethers.parseEther(process.env.MIN_BALANCE ?? "0.005");
const DAY = 24 * 3600 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let logFile = null;
const log = (...a) => {
  const line = [new Date().toISOString(), ...a].join(" ");
  console.log(line);
  if (logFile) fs.appendFileSync(logFile, line + "\n");
};

// ---------------------------------------------------------------- Telegram (optional)
const TG = process.env.TG_BOT_TOKEN && process.env.TG_CHAT_ID ? { token: process.env.TG_BOT_TOKEN, chat: process.env.TG_CHAT_ID } : null;
const lastAlert = new Map();
function alert(kind, text, { every = 0 } = {}) {
  log(`[${kind}]`, text);
  if (!TG) return;
  const now = Date.now();
  if (every && now - (lastAlert.get(kind) || 0) < every) return; // rate limit noisy kinds
  lastAlert.set(kind, now);
  const body = JSON.stringify({ chat_id: TG.chat, text: `Quellkey keeper · ${kind}\n${text}`, disable_web_page_preview: true });
  const req = https.request({ host: "api.telegram.org", path: `/bot${TG.token}/sendMessage`, method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) }, timeout: 10000 });
  req.on("error", (e) => log("telegram failed:", e.message));
  req.on("timeout", () => req.destroy());
  req.end(body);
}

async function main() {
  const { chainId } = await ethers.provider.getNetwork();
  const dir = path.join(__dirname, "..", "deployments");
  const d = JSON.parse(fs.readFileSync(path.join(dir, `${chainId}.json`), "utf8"));
  logFile = path.join(dir, `keeper-${chainId}.log`);
  const alarm = await ethers.getContractAt("Alarm", d.contracts.Alarm.address);
  const vault = await ethers.getContractAt("VaultValidator", d.contracts.VaultValidator.address);
  const [signer] = await ethers.getSigners();
  const statePath = path.join(dir, `keeper-${chainId}.json`);
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : { lastBlock: d.startBlock - 1, accounts: {} };
  const save = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 2));

  // Note: log block numbers here are L2 block numbers (eth_getLogs), unlike block.number inside contracts.
  async function index() {
    const head = await ethers.provider.getBlockNumber();
    for (let from = state.lastBlock + 1; from <= head; from += CHUNK) {
      const to = Math.min(head, from + CHUNK - 1);
      const logs = await vault.queryFilter("*", from, to);
      for (const l of logs) {
        const acct = l.args?.account;
        if (!acct) continue;
        if (l.fragment.name === "Installed" || l.fragment.name === "BackupReset") { if (state.accounts[acct] !== "flipped") state.accounts[acct] = "installed"; }
        else if (l.fragment.name === "Uninstalled") delete state.accounts[acct];
        else if (l.fragment.name === "Flipped") state.accounts[acct] = "flipped";
      }
      state.lastBlock = to;
      save();
    }
  }

  /** Accounts that flipForMany would really flip: installed, not flipped, with a backup key. */
  async function flippable(list) {
    const out = [];
    for (const a of list) {
      const x = await vault.accountData(a);
      if (!x.installed) { delete state.accounts[a]; continue; }
      if (x.flipped) { state.accounts[a] = "flipped"; continue; }
      if (x.pqKeyHash === ethers.ZeroHash) { state.accounts[a] = "no-key"; continue; } // never flipped by design
      out.push(a);
    }
    save();
    return out;
  }

  async function checkBalance() {
    const bal = await ethers.provider.getBalance(signer.address);
    if (bal < MIN_BAL) alert("low balance", `${signer.address} has ${ethers.formatEther(bal)} ETH (min ${ethers.formatEther(MIN_BAL)}). Top it up so flips can be paid for.`, { every: 6 * 3600 * 1000 });
    return bal;
  }

  const bal = await checkBalance();
  alert("start", `chain ${chainId} · vault ${vault.target} · keeper ${signer.address} · ${ethers.formatEther(bal)} ETH${DRY ? " · DRY RUN" : ""}`);
  let sawTrip = false, lastBeat = Date.now();

  for (;;) {
    try {
      await index();
      const tripped = await alarm.tripped();
      if (tripped && !sawTrip) {
        sawTrip = true;
        alert("ALARM TRIPPED", `trippedAtBlock (L1) ${await alarm.trippedAtBlock()}. Flipping every installed account now.`);
      }
      const pending = Object.entries(state.accounts).filter(([, s]) => s === "installed").map(([a]) => a);
      log(`tripped=${tripped}  accounts=${Object.keys(state.accounts).length}  to flip=${pending.length}`);
      if (tripped && pending.length) {
        await checkBalance();
        const todo = await flippable(pending);
        for (let i = 0; i < todo.length; i += BATCH) {
          const batch = todo.slice(i, i + BATCH);
          if (DRY) { log("would flip", batch.length, "accounts"); continue; }
          try {
            const tx = await vault.flipForMany(batch);
            log("flipForMany", batch.length, tx.hash);
            await tx.wait();
            for (const a of batch) state.accounts[a] = (await vault.isFlipped(a)) ? "flipped" : state.accounts[a];
            save();
            alert("flipped", `${batch.length} accounts · tx ${tx.hash}`);
          } catch (e) {
            alert("batch failed", e.shortMessage || e.message, { every: 10 * 60 * 1000 });
          }
        }
      }
      if (Date.now() - lastBeat > DAY) {
        lastBeat = Date.now();
        const counts = Object.values(state.accounts).reduce((m, s) => ((m[s] = (m[s] || 0) + 1), m), {});
        alert("heartbeat", `alive · tripped=${tripped} · ${JSON.stringify(counts)} · ${ethers.formatEther(await checkBalance())} ETH`);
      }
      if (ONCE) break;
      await sleep(tripped && pending.length ? 5000 : POLL);
    } catch (e) {
      // RPC hiccups must not stop the keeper
      alert("error", e.shortMessage || e.message, { every: 30 * 60 * 1000 });
      if (ONCE) throw e;
      await sleep(Math.min(POLL, 30000));
    }
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
