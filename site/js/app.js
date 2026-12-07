import { NET, CHAIN_ID, DEPLOYED, NO_GUARDIAN } from "./config.js";
import { ethers, provider, read, connect, eth, short, link, entryPoint, ENTRYPOINT, logsSince } from "./chain.js";
import * as wots from "./wots.js";

const $ = (id) => document.getElementById(id);
const CURVES = ["secp160r1", "secp192r1", "secp224r1"];
let W = null; // connected wallet

const say = (id, text, kind = "") => { const el = $(id); el.textContent = text; el.className = "msg " + kind; };
const kv = (rows) => rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("");
const st = (txt, c) => `<span class="st ${c}">${txt}</span>`;
const addrOk = (a) => ethers.isAddress(a);
const errText = (e) => e?.shortMessage || e?.reason || e?.info?.error?.message || e?.message || String(e);

// ------------------------------------------------------------ chrome
$("netTxt").textContent = DEPLOYED ? NET.name.toUpperCase() : "PRE-LAUNCH";
$("ftNet").textContent = `${NET.name} · ${CHAIN_ID}`;
if (!DEPLOYED) $("prelaunch").hidden = false;

function showTab() {
  const t = (location.hash || "#scan").slice(1);
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.t === t));
  document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("on", p.id === "p-" + t));
  if (t === "alarm") loadAlarm();
}
addEventListener("hashchange", showTab);
showTab();

$("connectBtn").onclick = async () => {
  try {
    if (!DEPLOYED) throw new Error("Contracts are not deployed yet.");
    W = await connect();
    $("connectBtn").textContent = short(W.address);
    if (!$("bkAcct").value) $("bkAcct").value = W.address;
  } catch (e) { alert(errText(e)); }
};
async function needWallet() { if (!W) { $("connectBtn").click(); await new Promise((r) => setTimeout(r, 50)); } if (!W) throw new Error("Connect a wallet first."); return W; }

// ------------------------------------------------------------ scan
const qa = new URLSearchParams(location.search).get("addr");
if (qa) { $("scanAddr").value = qa; setTimeout(() => $("scanBtn").click()); }

$("scanBtn").onclick = async () => {
  const a = $("scanAddr").value.trim();
  if (!addrOk(a)) return say("scanMsg", "That is not a valid address.", "err");
  say("scanMsg", "Reading…");
  try {
    const [code, nonce, bal] = await Promise.all([provider.getCode(a), provider.getTransactionCount(a), provider.getBalance(a)]);
    const isContract = code !== "0x";
    const rows = [
      ["Type", isContract ? "Contract / smart account" : "Wallet (EOA)"],
      ["Balance", eth(bal, 5) + " ETH"],
      ["Transactions sent", nonce.toLocaleString("en-US")],
      ["Public key onchain", isContract ? st("n/a", "n") : nonce > 0 ? st("Exposed", "r") : st("Not yet", "y")],
    ];
    if (DEPLOYED) {
      const [h, count] = await read.registry.commitmentOf(a);
      rows.push(["Backup committed", count > 0n ? st("Committed", "g") : st("None", "y")]);
      if (count > 0n) {
        rows.push(["Latest key hash", short(h)], ["Entries", count.toString()]);
        const t = await firstCommitTime(a);
        if (t) rows.push(["First committed", t]);
      }
      if (isContract) {
        const d = await read.vault.accountData(a);
        rows.push(["Vault module", d.installed ? (d.flipped ? st("Flipped", "r") : st("Installed", "g")) : st("Not installed", "n")]);
        if (d.installed) rows.push(["Key index", d.keyIndex.toString()]);
      }
    } else rows.push(["Backup committed", st("Pre-launch", "n")]);
    $("scanOut").innerHTML = kv(rows);
    say("scanMsg", "");
  } catch (e) { say("scanMsg", errText(e), "err"); }
};

// The Registry keeps first/latest/count; the time of an entry is the block of its Committed log.
const COMMITTED = ethers.id("Committed(address,bytes32,uint256,address)");
async function firstCommitTime(account) {
  try {
    const logs = await logsSince(NET.contracts.registry, NET.deployBlock || 0, COMMITTED, ethers.zeroPadValue(account, 32).toLowerCase());
    if (!logs.length) return null;
    const t = logs[0].timeStamp || (await provider.getBlock(logs[0].blockNumber)).timestamp;
    return new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  } catch { return null; } // some RPCs cap log ranges
}
/** One-time keys are bound to { chain, vault contract, account }. */
const keyDomain = (account) => wots.domain(CHAIN_ID, NET.contracts.vault, account);

// ------------------------------------------------------------ backup
let SEED = null, PK = null, CHECK = [];
const groups = (s) => s.slice(2).match(/.{8}/g);
function step(n) {
  document.querySelectorAll(".step").forEach((s) => s.classList.toggle("on", s.dataset.s == n));
  document.querySelectorAll(".steps span").forEach((s, i) => s.classList.toggle("on", i < n));
}
const kind = () => document.querySelector("input[name=kind]:checked").value;

$("bkNext1").onclick = () => {
  const a = $("bkAcct").value.trim();
  if (!addrOk(a)) return say("bkMsg1", "Enter the account address first (or connect a wallet).", "err");
  SEED = wots.generateSeed();
  $("seedGrid").innerHTML = groups(SEED).map((g, i) => `<div><i>${i + 1}</i>${g}</div>`).join("");
  say("bkMsg1", "");
  step(2);
};
$("seedCopy").onclick = () => navigator.clipboard.writeText(SEED);
$("seedDl").onclick = () => {
  const acct = ethers.getAddress($("bkAcct").value.trim());
  const txt = `Quellkey backup seed\nAccount: ${acct}\nSeed: ${SEED}\nGroups: ${groups(SEED).join(" ")}\n\nKeep this offline. After the flip it is the only key to the account.\n`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([txt], { type: "text/plain" }));
  a.download = `quellkey-seed-${acct.slice(2, 8)}.txt`;
  a.click();
};
$("bkNext2").onclick = () => {
  const i = Math.floor(Math.random() * 8); let j; do { j = Math.floor(Math.random() * 8); } while (j === i);
  CHECK = [i, j].sort((x, y) => x - y);
  $("vLab1").textContent = `Group ${CHECK[0] + 1}`; $("vLab2").textContent = `Group ${CHECK[1] + 1}`;
  $("v1").value = ""; $("v2").value = ""; say("bkMsg3", "");
  step(3);
};
$("bkBack3").onclick = () => step(2);
$("bkNext3").onclick = async () => {
  const g = groups(SEED);
  const ok = $("v1").value.trim().toLowerCase() === g[CHECK[0]] && $("v2").value.trim().toLowerCase() === g[CHECK[1]];
  if (!ok) return say("bkMsg3", "Those groups do not match. Check your copy.", "err");
  say("bkMsg3", "Computing the one-time public key…");
  await new Promise((r) => setTimeout(r, 20));
  const acct = ethers.getAddress($("bkAcct").value.trim());
  // Before launch the vault address is unknown, and the key is bound to it: the hash is computed at launch.
  PK = DEPLOYED ? wots.publicKeyHash(SEED, keyDomain(acct), 0) : null;
  $("bkSummary").innerHTML = kv([["Account", short(acct)], ["Key index", "0"], ["Public key hash", PK ? short(PK) : "computed at launch"], ["Scheme", "WOTS+ · keccak256 · w=16"]]);
  const sa = kind() === "sa";
  $("bkEoa").hidden = sa; $("bkSa").hidden = !sa;
  if (sa) {
    const owner = W?.address || "<your ECDSA owner address>";
    const init = W && PK ? ethers.AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [W.address, PK]) : `abi.encode(owner, ${PK || "<key hash, computed at launch>"})`;
    $("bkInstall").textContent = `moduleTypeId: 1\nmodule:       ${NET.contracts.vault || "<VaultValidator — not deployed yet>"}\ninitData:     ${init}\n\nowner = ${owner} (signs with ECDSA until the flip)`;
  }
  step(4);
  say("bkMsg4", DEPLOYED ? "" : "Pre-launch: you can keep this seed; committing opens at launch.");
};
$("bkCopyInstall").onclick = () => navigator.clipboard.writeText($("bkInstall").textContent);
$("bkCommit").onclick = async () => {
  try {
    const w = await needWallet();
    const acct = ethers.getAddress($("bkAcct").value.trim());
    if (acct !== w.address) throw new Error("Connect the wallet that matches the account above.");
    if (!PK) throw new Error("Pre-launch: committing opens at launch.");
    const [, count] = await read.registry.commitmentOf(acct);
    say("bkMsg4", "Confirm in your wallet…");
    const tx = count > 0n ? await w.registry.rotate(PK) : await w.registry.commit(PK);
    say("bkMsg4", "Sent " + short(tx.hash) + "…");
    await tx.wait();
    $("bkMsg4").innerHTML = `Committed. <a href="${link("tx", tx.hash)}" target="_blank" rel="noopener">View transaction</a>`;
    $("bkMsg4").className = "msg ok";
  } catch (e) { say("bkMsg4", errText(e), "err"); }
};

// ------------------------------------------------------------ vault
$("vtRead").onclick = async () => {
  const a = $("vtAddr").value.trim();
  if (!addrOk(a)) return say("vtMsg", "Enter a smart-account address.", "err");
  if (!DEPLOYED) return say("vtMsg", "Pre-launch: nothing to read yet.", "err");
  try {
    const d = await read.vault.accountData(a);
    $("vtOut").innerHTML = kv([
      ["Module", d.installed ? st("Installed", "g") : st("Not installed", "n")],
      ["Mode", d.flipped ? st("Post-quantum", "r") : st("ECDSA", "g")],
      ["Owner (ECDSA)", d.installed ? short(d.owner) : "—"],
      ["Next key index", d.keyIndex.toString()],
      ["Current key hash", d.installed ? short(d.pqKeyHash) : "—"],
    ]);
    $("sgAcct").value = ethers.getAddress(a); $("sgIdx").value = d.keyIndex.toString();
    if (!$("rsAcct").value) $("rsAcct").value = ethers.getAddress(a);
    say("vtMsg", "");
  } catch (e) { say("vtMsg", errText(e), "err"); }
};
$("vtFlip").onclick = async () => {
  try {
    const a = $("vtAddr").value.trim(); if (!addrOk(a)) throw new Error("Enter a smart-account address.");
    const w = await needWallet();
    say("vtMsg", "Confirm in your wallet…");
    const tx = await w.vault.flipFor(a); await tx.wait();
    say("vtMsg", "Flipped. The account now accepts only one-time signatures.", "ok");
    $("vtRead").click();
  } catch (e) { say("vtMsg", errText(e), "err"); }
};
$("sgBtn").onclick = async () => {
  try {
    const seed = $("sgSeed").value.trim(), acct = $("sgAcct").value.trim(), idx = $("sgIdx").value.trim(), h = $("sgHash").value.trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(seed)) throw new Error("Seed must be 0x + 64 hex characters.");
    if (!addrOk(acct)) throw new Error("Bad account address.");
    if (!/^\d+$/.test(idx)) throw new Error("Key index must be a whole number.");
    if (!/^0x[0-9a-fA-F]{64}$/.test(h)) throw new Error("userOpHash must be 32 bytes.");
    if (!DEPLOYED) throw new Error("Pre-launch: the vault address is not known yet, and keys are bound to it.");
    const dom = keyDomain(acct);
    const d = await read.vault.accountData(acct);
    if (d.installed && d.keyIndex.toString() === idx && wots.publicKeyHash(seed.toLowerCase(), dom, Number(idx)) !== d.pqKeyHash)
      throw new Error("This seed does not match the key the vault expects at this index.");
    guardIndex(dom.account, Number(idx), h); // refuses a second, different message for one index
    say("sgMsg", "Signing…"); await new Promise((r) => setTimeout(r, 20));
    const r = wots.signUserOp(seed.toLowerCase(), dom, Number(idx), h);
    rememberIndex(dom.account, Number(idx), h, null);
    $("sgOut").hidden = false; $("sgOut").textContent = r.signature;
    say("sgMsg", `2,176 bytes. Next key hash ${short(r.nextPkHash)}. Use each index once.`, "ok");
  } catch (e) { say("sgMsg", errText(e), "err"); }
};
$("sgCopy").onclick = () => navigator.clipboard.writeText($("sgOut").textContent);

// ------------------------------------------------------------ one signature per key index
// WOTS keys are one-time: two different messages signed with one index leak enough to forge a third.
// This browser remembers what it signed for every (chain, vault, account, index).
const idxKey = (account, idx) => `qk-signed-${CHAIN_ID}-${NET.contracts.vault}-${ethers.getAddress(account)}-${idx}`.toLowerCase();
const savedIndex = (account, idx) => JSON.parse(localStorage.getItem(idxKey(account, idx)) || "null");
function guardIndex(account, idx, opHash) {
  const s = savedIndex(account, idx);
  if (s && s.opHash.toLowerCase() !== opHash.toLowerCase())
    throw new Error(`Key index ${idx} already signed a different operation (${short(s.opHash)}) in this browser. Signing another one could let anyone who saw both forge a third. Re-send the saved operation instead.`);
}
function rememberIndex(account, idx, opHash, op) {
  localStorage.setItem(idxKey(account, idx), JSON.stringify({ opHash, op, at: Date.now() }));
}

// ------------------------------------------------------------ rescue (send from a flipped account)
const VGL = 400_000n, CGL_DEFAULT = 150_000n, PVG = 80_000n;
const coder = ethers.AbiCoder.defaultAbiCoder();
const pack128 = (hi, lo) => ethers.solidityPacked(["uint128", "uint128"], [hi, lo]);
const MSA = new ethers.Interface(["function execute(bytes32 mode, bytes executionCalldata)"]);
const opJson = (op) => Object.fromEntries(Object.entries(op).map(([k, v]) => [k, typeof v === "bigint" ? ethers.toQuantity(v) : v]));
const opFromJson = (o) => ({ ...o, nonce: BigInt(o.nonce), preVerificationGas: BigInt(o.preVerificationGas) });
let RS = null; // { acct, idx, op, opHash, saved, gasLimit }

const rsSel = () => { $("rsDataF").hidden = $("rsKind").value !== "call"; $("rsKeyF").hidden = $("rsLayout").value !== "custom"; };
$("rsKind").onchange = rsSel; $("rsLayout").onchange = rsSel;
["rsAcct", "rsSeed", "rsKind", "rsTo", "rsAmt", "rsData", "rsLayout", "rsKey"].forEach((id) => $(id).addEventListener("input", () => { RS = null; $("rsSend").disabled = $("rsDl").disabled = true; }));

/** The 192-bit nonce key that makes each account type pick this validator. */
function nonceKey(layout, validator) {
  const v = BigInt(validator);
  if (layout === "ref") return v << 32n; // nonce = validator(20) ‖ 0(4) ‖ seq(8)  (reference account, Safe7579)
  if (layout === "kernel") return 0n; // Kernel v3 with Quellkey as ROOT validator: mode 0x00 ‖ type 0x00 root (tested on testnet, v3.0 + v3.1)
  if (layout === "nexus") return v; // key(3)=0 ‖ mode 0x00 validate ‖ validator(20)
  const raw = $("rsKey").value.trim();
  if (!/^0x[0-9a-fA-F]{1,48}$/.test(raw)) throw new Error("Nonce key must be hex, at most 24 bytes.");
  return BigInt(raw);
}
const revertReason = (e) => {
  const data = e?.data || e?.info?.error?.data || e?.error?.data;
  try { const p = entryPoint.interface.parseError(typeof data === "string" ? data : data?.data); if (p) return p.args.reason || p.name; } catch { /* not an EntryPoint error */ }
  return errText(e);
};

/** handleOps via eth_call with the vault's key slot overridden to a throwaway key: proves the op works
 *  (nonce layout, funds, call) without using the real one-time key. */
async function dryRun(op, dom, idx, gasLimit) {
  const dummy = wots.generateSeed();
  const base = BigInt(ethers.keccak256(coder.encode(["address", "uint256"], [dom.account, 0]))); // VaultValidator._accounts[account]
  const slot = ethers.toBeHex(base + 1n, 32); // .pqKeyHash
  const opHash = await entryPoint.getUserOpHash(op);
  const signed = { ...op, signature: wots.signUserOp(dummy, dom, idx, opHash).signature };
  const data = entryPoint.interface.encodeFunctionData("handleOps", [[signed], dom.account]);
  await provider.send("eth_call", [{ to: ENTRYPOINT, data, gas: ethers.toQuantity(gasLimit) }, "latest", { [NET.contracts.vault]: { stateDiff: { [slot]: wots.publicKeyHash(dummy, dom, idx) } } }]);
}

$("rsBuild").onclick = async () => {
  RS = null; $("rsSend").disabled = $("rsDl").disabled = true; $("rsOut").innerHTML = "";
  try {
    if (!DEPLOYED) throw new Error("Pre-launch: nothing to rescue yet.");
    const acctIn = $("rsAcct").value.trim(), seed = $("rsSeed").value.trim().toLowerCase();
    if (!addrOk(acctIn)) throw new Error("Enter the flipped smart-account address.");
    if (!/^0x[0-9a-f]{64}$/.test(seed)) throw new Error("Seed must be 0x + 64 hex characters.");
    const acct = ethers.getAddress(acctIn), dom = keyDomain(acct);
    say("rsMsg", "Reading the account…");
    const d = await read.vault.accountData(acct);
    if (!d.installed) throw new Error("The Quellkey module is not installed on this account.");
    if (!d.flipped) throw new Error("This account has not flipped: it still signs with its normal wallet key. Use your wallet.");
    const idx = Number(d.keyIndex);
    if (wots.publicKeyHash(seed, dom, idx) !== d.pqKeyHash) throw new Error(`This seed does not match key index ${idx} of this account.`);

    const saved = savedIndex(acct, idx);
    if (saved?.op) {
      RS = { acct, idx, op: opFromJson(saved.op), opHash: saved.opHash, saved: true, gasLimit: VGL + CGL_DEFAULT * 2n + PVG + 200_000n, seed, dom };
      $("rsOut").innerHTML = kv([["Key index", String(idx)], ["Saved operation", short(saved.opHash)], ["Signed", new Date(saved.at).toLocaleString()]]);
      say("rsMsg", "A signed operation for this key index is saved in this browser. It will be re-sent exactly as it is.", "ok");
      $("rsSend").disabled = $("rsDl").disabled = false;
      return;
    }

    // the call the account should make
    const kind = $("rsKind").value;
    const to = $("rsTo").value.trim();
    if (!addrOk(to)) throw new Error("Enter the destination address.");
    const value = ethers.parseEther($("rsAmt").value.trim() || "0");
    const data = kind === "call" ? ($("rsData").value.trim() || "0x") : "0x";
    if (!ethers.isHexString(data)) throw new Error("Call data must be hex.");
    if (kind === "eth" && value === 0n) throw new Error("Enter an amount.");
    const callData = MSA.encodeFunctionData("execute", [ethers.ZeroHash, ethers.solidityPacked(["address", "uint256", "bytes"], [to, value, data])]);

    let cgl = CGL_DEFAULT;
    if (kind === "call") {
      try { cgl = (await provider.estimateGas({ from: acct, to, value, data })) * 3n / 2n + 30_000n; } catch (e) { throw new Error("That call fails when sent from the account: " + errText(e)); }
    }
    const key = nonceKey($("rsLayout").value, NET.contracts.vault);
    const nonce = await entryPoint.getNonce(acct, key);
    const fd = await provider.getFeeData();
    const maxFee = ((fd.maxFeePerGas || fd.gasPrice || 1_000_000_000n) * 2n);
    const prio = fd.maxPriorityFeePerGas && fd.maxPriorityFeePerGas < maxFee ? fd.maxPriorityFeePerGas : 0n;
    const op = { sender: acct, nonce, initCode: "0x", callData, accountGasLimits: pack128(VGL, cgl), preVerificationGas: PVG, gasFees: pack128(prio, maxFee), paymasterAndData: "0x", signature: "0x" };
    const opHash = await entryPoint.getUserOpHash(op);
    const gasLimit = VGL + cgl + PVG + 200_000n;
    const maxCost = (VGL + cgl + PVG) * maxFee;
    const [bal, dep] = await Promise.all([provider.getBalance(acct), entryPoint.balanceOf(acct)]);
    const rows = [["Key index", String(idx)], ["Nonce", ethers.toQuantity(nonce)], ["Max gas cost", eth(maxCost, 6) + " ETH"], ["Account balance", eth(bal, 6) + " ETH" + (dep > 0n ? ` + ${eth(dep, 6)} deposit` : "")]];
    if (bal + dep < maxCost + (kind === "eth" ? value : 0n)) throw new Error(`Not enough ETH in the account for ${kind === "eth" ? "the amount plus " : ""}gas (needs about ${eth(maxCost + value, 6)} ETH).`);

    say("rsMsg", "Dry run with a throwaway key…");
    try {
      await dryRun(op, dom, idx, gasLimit);
      rows.push(["Dry run", st("Passed", "g")]);
    } catch (e) {
      const r = revertReason(e);
      if (/override|unsupported|not supported|invalid argument|params/i.test(r) && !/AA\d\d/.test(r)) {
        rows.push(["Dry run", st("Not available on this RPC", "y")]);
      } else {
        $("rsOut").innerHTML = kv(rows.concat([["Dry run", st("Failed", "r")]]));
        throw new Error(/AA24|AA23/.test(r) ? `The account did not accept the signature in the dry run (${r}). Check "Account type": it decides how the nonce selects this validator.` : `Dry run failed: ${r}`);
      }
    }
    $("rsOut").innerHTML = kv(rows);
    RS = { acct, idx, op, opHash, saved: false, gasLimit, seed, dom };
    say("rsMsg", "Ready. Nothing has been signed with your real key yet.", "ok");
    $("rsSend").disabled = $("rsDl").disabled = false;
  } catch (e) { say("rsMsg", errText(e), "err"); }
};

/** Sign once (or reuse the saved signature) and remember it before it leaves the page. */
function rsSigned() {
  if (!RS) throw new Error("Build and check first.");
  if (RS.saved) return RS.op;
  guardIndex(RS.acct, RS.idx, RS.opHash);
  const sig = wots.signUserOp(RS.seed, RS.dom, RS.idx, RS.opHash).signature;
  const op = { ...RS.op, signature: sig };
  rememberIndex(RS.acct, RS.idx, RS.opHash, opJson(op));
  RS = { ...RS, op, saved: true };
  return op;
}

$("rsSend").onclick = async () => {
  try {
    const w = await needWallet();
    const op = rsSigned();
    say("rsMsg", "Confirm in your wallet (it pays the gas; the account pays it back)…");
    const tx = await w.entryPoint.handleOps([op], w.address, { gasLimit: RS.gasLimit });
    say("rsMsg", "Sent " + short(tx.hash) + "…");
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => { try { return entryPoint.interface.parseLog(l); } catch { return null; } }).find((x) => x?.name === "UserOperationEvent");
    const okOp = ev?.args?.success;
    $("rsMsg").innerHTML = `${okOp ? "Done: the account made the call." : "The operation ran but its call reverted (the key index still moved on)."} <a href="${link("tx", tx.hash)}" target="_blank" rel="noopener">View transaction</a>`;
    $("rsMsg").className = "msg " + (okOp ? "ok" : "err");
    if (ev) localStorage.removeItem(idxKey(RS.acct, RS.idx)); // the index is used up onchain
    RS = null; $("rsSend").disabled = $("rsDl").disabled = true;
  } catch (e) { say("rsMsg", revertReason(e), "err"); }
};

$("rsDl").onclick = () => {
  try {
    const op = rsSigned();
    const doc = { entryPoint: ENTRYPOINT, chainId: CHAIN_ID, userOpHash: RS.opHash, userOp: opJson(op) };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }));
    a.download = `quellkey-op-${RS.acct.slice(2, 8)}-k${RS.idx}.json`;
    a.click();
    say("rsMsg", "Signed and saved. Send this exact operation (any bundler, or handleOps); do not sign another one for this index.", "ok");
  } catch (e) { say("rsMsg", errText(e), "err"); }
};

// ------------------------------------------------------------ alarm
async function loadAlarm() {
  if (!DEPLOYED) {
    $("alSt").textContent = "Pre-launch";
    $("alKv").innerHTML = kv([["Threshold", "secp192r1 (tier 1)"], ["Reveal delay", "20 L1 blocks"], ["Guardian", "None: only a solved bounty trips it"]]);
    $("alTiers").innerHTML = CURVES.map((c, i) => `<tr><td>${i}</td><td>${c}</td><td>TBA</td><td>${st("Pre-launch", "n")}</td><td>—</td></tr>`).join("");
    return;
  }
  try {
    const [tripped, at, thr, delay, guardian, used, seed, tiers] = await Promise.all([
      read.alarm.tripped(), read.alarm.trippedAtBlock(), read.alarm.thresholdTier(), read.alarm.revealDelay(),
      read.alarm.guardian(), read.alarm.guardianUsed(), read.alarm.seed(), Promise.all([0, 1, 2].map((t) => read.alarm.getTier(t))),
    ]);
    $("alSt").outerHTML = tripped ? `<span class="st r" id="alSt">Tripped</span>` : `<span class="st g" id="alSt">Armed</span>`;
    $("alKv").innerHTML = kv([
      ["Threshold", `${CURVES[Number(thr)]} (tier ${thr})`],
      ["Reveal delay", `${delay} L1 blocks`],
      ["Guardian", guardian.toLowerCase() === NO_GUARDIAN ? "None: only a solved bounty trips it" : `<a href="${link("address", guardian)}" target="_blank" rel="noopener">${short(guardian)}</a>${used ? " · used" : ""}`],
      ["Seed", short(seed)],
      ...(tripped ? [["Tripped at L1 block", at.toString()]] : []),
    ]);
    $("alTiers").innerHTML = tiers.map((t, i) => `<tr><td>${i}</td><td>${CURVES[i]}</td><td>${eth(t.bounty)} ETH</td><td>${t.broken ? st("Broken", "r") : st("Standing", "g")}</td><td title="${ethers.toBeHex(t.qx)}">${short(ethers.toBeHex(t.qx))}</td></tr>`).join("");
  } catch (e) { $("alKv").innerHTML = kv([["Error", errText(e)]]); }
}
$("fdBtn").onclick = async () => {
  try {
    const w = await needWallet();
    const v = ethers.parseEther($("fdAmt").value.trim() || "0");
    if (v === 0n) throw new Error("Enter an amount.");
    say("fdMsg", "Confirm in your wallet…");
    const tx = await w.alarm.fund(Number($("fdTier").value), { value: v }); await tx.wait();
    say("fdMsg", "Funded. Thank you.", "ok"); loadAlarm();
  } catch (e) { say("fdMsg", errText(e), "err"); }
};
const claimKey = (addr, tier) => `pc-claim-${CHAIN_ID}-${addr}-${tier}`;
$("clCommit").onclick = async () => {
  try {
    const w = await needWallet();
    const k = BigInt($("clK").value.trim()); const tier = Number($("clTier").value);
    const salt = ethers.hexlify(ethers.randomBytes(32));
    const h = await read.alarm.claimHash(k, w.address, salt);
    localStorage.setItem(claimKey(w.address, tier), JSON.stringify({ k: k.toString(), salt }));
    say("clMsg", "Confirm in your wallet…");
    const tx = await w.alarm.commitClaim(h); await tx.wait();
    const delay = await read.alarm.revealDelay();
    say("clMsg", `Committed. Reveal after ${delay} L1 blocks (about ${Math.round(Number(delay) * 12 / 60)} min). Salt is saved in this browser.`, "ok");
  } catch (e) { say("clMsg", errText(e), "err"); }
};
$("clReveal").onclick = async () => {
  try {
    const w = await needWallet(); const tier = Number($("clTier").value);
    const saved = JSON.parse(localStorage.getItem(claimKey(w.address, tier)) || "null");
    if (!saved) throw new Error("No saved commitment for this tier in this browser.");
    say("clMsg", "Confirm in your wallet…");
    const tx = await w.alarm.revealClaim(tier, BigInt(saved.k), saved.salt); await tx.wait();
    localStorage.removeItem(claimKey(w.address, tier));
    say("clMsg", "Accepted. The bounty was paid to your address.", "ok"); loadAlarm();
  } catch (e) { say("clMsg", errText(e), "err"); }
};
