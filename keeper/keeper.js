#!/usr/bin/env node
// Quellkey keeper: watches the Alarm and, once it trips, flips every account that installed the vault.
// Anyone can run it: flipForMany is permissionless after a trip, and the keeper wallet only pays gas.
// Running more than one keeper is fine: an account that is already flipped is skipped, not reverted.
//
//   npm install
//   cp .env.example .env        # set KEEPER_PRIVATE_KEY (a fresh wallet with a little ETH), optional TG_*
//   node keeper.js              # or: DRY_RUN=1 node keeper.js, ONCE=1 node keeper.js
//
// Only dependency: ethers v6. No Hardhat, no build step.
"use strict";
const fs = require("fs");
const path = require("path");
const https = require("https");
const { ethers } = require("ethers");

// ------------------------------------------------------------------ config
loadEnv(path.join(__dirname, ".env"));
const NETWORKS = {
  4663: { name: "mainnet", rpc: "https://rpc.mainnet.chain.robinhood.com", alarm: "0xe905FDc191f36bDc9839192497205662D5ae0485", vault: "0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d", startBlock: 131539767 },
  46630: { name: "testnet", rpc: "https://rpc.testnet.chain.robinhood.com", alarm: "0xfa7086233015C6Fa3E73D074dc62B85af28aEee3", vault: "0xab75827a73a333A250A4bb70b32f6070B6B157f5", startBlock: 161722629 },
};
const CHAIN_ID = Number(env("CHAIN_ID", "4663"));
const NET = { ...(NETWORKS[CHAIN_ID] || {}) };
if (process.env.RPC_URL) NET.rpc = process.env.RPC_URL;
if (process.env.ALARM_ADDRESS) NET.alarm = process.env.ALARM_ADDRESS;
if (process.env.VAULT_ADDRESS) NET.vault = process.env.VAULT_ADDRESS;
if (process.env.START_BLOCK) NET.startBlock = Number(process.env.START_BLOCK);
for (const k of ["rpc", "alarm", "vault"]) if (!NET[k]) die(`missing ${k}: set CHAIN_ID to 4663 or 46630, or set RPC_URL / ALARM_ADDRESS / VAULT_ADDRESS`);
NET.startBlock ??= 0;

const POLL = Number(env("POLL_MS", "60000"));
const BATCH = Number(env("BATCH", "70"));
const CHUNK = Number(env("LOG_CHUNK", "20000"));
const DRY = env("DRY_RUN", "0") === "1";
const ONCE = env("ONCE", "0") === "1";
const MIN_BAL = ethers.parseEther(env("MIN_BALANCE", "0.005"));
const STATE = path.resolve(env("STATE_FILE", path.join(__dirname, `state-${CHAIN_ID}.json`)));
const DAY = 24 * 3600 * 1000;

const ALARM_ABI = ["function tripped() view returns (bool)", "function trippedAtBlock() view returns (uint256)"];
const VAULT_ABI = [
  "event Installed(address indexed account, address indexed owner, bytes32 indexed pqKeyHash)",
  "event Uninstalled(address indexed account)",
  "event BackupReset(address indexed account, bytes32 indexed pqKeyHash)",
  "event Flipped(address indexed account, address indexed by, uint256 blockNumber)",
  "function accountData(address) view returns (tuple(address owner,bool installed,bool flipped,uint64 keyIndex,bytes32 pqKeyHash))",
  "function flipForMany(address[] accounts)",
];

// ------------------------------------------------------------------ helpers
function env(k, d) { return process.env[k] ?? d; }
function die(msg) { console.error(msg); process.exit(2); }
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

const TG = process.env.TG_BOT_TOKEN && process.env.TG_CHAT_ID ? { token: process.env.TG_BOT_TOKEN, chat: process.env.TG_CHAT_ID } : null;
const lastAlert = new Map();
function alert(kind, text, every = 0) {
  log(`[${kind}]`, text);
  if (!TG) return;
  if (every && Date.now() - (lastAlert.get(kind) || 0) < every) return;
  lastAlert.set(kind, Date.now());
  const body = JSON.stringify({ chat_id: TG.chat, text: `Quellkey keeper · ${kind}\n${text}`, disable_web_page_preview: true });
  const req = https.request({ host: "api.telegram.org", path: `/bot${TG.token}/sendMessage`, method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) }, timeout: 10000 });
  req.on("error", (e) => log("telegram failed:", e.message));
  req.on("timeout", () => req.destroy());
  req.end(body);
}

// ------------------------------------------------------------------ main
async function main() {
  const provider = new ethers.JsonRpcProvider(NET.rpc, CHAIN_ID, { staticNetwork: true });
  const key = process.env.KEEPER_PRIVATE_KEY;
  if (!key && !DRY) die("set KEEPER_PRIVATE_KEY in .env (a fresh wallet with a little ETH), or run with DRY_RUN=1");
  const wallet = key ? new ethers.Wallet(key, provider) : null;
  const alarm = new ethers.Contract(NET.alarm, ALARM_ABI, provider);
  const vault = new ethers.Contract(NET.vault, VAULT_ABI, wallet || provider);

  const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { lastBlock: NET.startBlock - 1, accounts: {} };
  const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));

  // index Installed / BackupReset / Uninstalled / Flipped (log block numbers are L2 blocks)
  async function index() {
    const head = await provider.getBlockNumber();
    for (let from = state.lastBlock + 1; from <= head; from += CHUNK) {
      const to = Math.min(head, from + CHUNK - 1);
      for (const l of await vault.queryFilter("*", from, to)) {
        const a = l.args?.account;
        if (!a) continue;
        const ev = l.fragment?.name;
        if (ev === "Installed" || ev === "BackupReset") { if (state.accounts[a] !== "flipped") state.accounts[a] = "installed"; }
        else if (ev === "Uninstalled") delete state.accounts[a];
        else if (ev === "Flipped") state.accounts[a] = "flipped";
      }
      state.lastBlock = to;
      save();
    }
  }

  // re-check each candidate onchain: only installed, not flipped, with a key, is really flippable
  async function flippable(list) {
    const out = [];
    for (const a of list) {
      const d = await vault.accountData(a);
      if (!d.installed) delete state.accounts[a];
      else if (d.flipped) state.accounts[a] = "flipped";
      else if (d.pqKeyHash === ethers.ZeroHash) state.accounts[a] = "no-key"; // never flipped by design
      else out.push(a);
    }
    save();
    return out;
  }

  async function balance() {
    if (!wallet) return 0n;
    const b = await provider.getBalance(wallet.address);
    if (b < MIN_BAL) alert("low balance", `${wallet.address} has ${ethers.formatEther(b)} ETH (min ${ethers.formatEther(MIN_BAL)}). Top it up so flips can be paid for.`, 6 * 3600 * 1000);
    return b;
  }

  alert("start", `chain ${CHAIN_ID} (${NET.name || "custom"}) · vault ${NET.vault} · keeper ${wallet ? wallet.address : "none"} · ${ethers.formatEther(await balance())} ETH${DRY ? " · DRY RUN" : ""}`);
  let sawTrip = false, lastBeat = Date.now();

  for (;;) {
    let pending = [], tripped = false;
    try {
      await index();
      tripped = await alarm.tripped();
      if (tripped && !sawTrip) { sawTrip = true; alert("ALARM TRIPPED", `trippedAtBlock (L1) ${await alarm.trippedAtBlock()}. Flipping every installed account now.`); }
      pending = Object.entries(state.accounts).filter(([, s]) => s === "installed").map(([a]) => a);
      log(`tripped=${tripped} accounts=${Object.keys(state.accounts).length} to-flip=${pending.length} indexed-to=${state.lastBlock}`);
      if (tripped && pending.length) {
        await balance();
        const todo = await flippable(pending);
        for (let i = 0; i < todo.length; i += BATCH) {
          const batch = todo.slice(i, i + BATCH);
          if (DRY) { log("would flip", batch.length, "accounts:", batch.join(",")); continue; }
          try {
            const tx = await vault.flipForMany(batch);
            log("flipForMany", batch.length, tx.hash);
            await tx.wait();
            for (const a of batch) if ((await vault.accountData(a)).flipped) state.accounts[a] = "flipped";
            save();
            alert("flipped", `${batch.length} accounts · tx ${tx.hash}`);
          } catch (e) { alert("batch failed", e.shortMessage || e.message, 10 * 60 * 1000); }
        }
      }
      if (Date.now() - lastBeat > DAY) {
        lastBeat = Date.now();
        const counts = Object.values(state.accounts).reduce((m, s) => ((m[s] = (m[s] || 0) + 1), m), {});
        alert("heartbeat", `alive · tripped=${tripped} · ${JSON.stringify(counts)} · ${ethers.formatEther(await balance())} ETH`);
      }
    } catch (e) {
      alert("error", e.shortMessage || e.message, 30 * 60 * 1000); // RPC hiccups must not stop the keeper
      if (ONCE) throw e;
    }
    if (ONCE) break;
    await sleep(tripped && pending.length ? 5000 : POLL);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
