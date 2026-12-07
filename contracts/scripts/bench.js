// Gas benchmarks for Quellkey, measured on the Hardhat network with the same contracts and compiler settings
// as mainnet (solc 0.8.24, optimizer 200 runs, viaIR, cancun).
//   npx hardhat run scripts/bench.js            -> prints a table and writes bench/bench.json
//   BENCH_SAMPLES=1000 npx hardhat run scripts/bench.js
// Real-EntryPoint numbers (full userOps through EntryPoint v0.7) come from test/compat.test.js and are added
// by scripts/bench-entrypoint.js; `npm run bench` runs both.
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");
const { mine } = require("@nomicfoundation/hardhat-network-helpers");
const wots = require("../lib/wots");
const { derive } = require("./alarm-points");
const { CURVES, mul } = require("./curves");

const SAMPLES = Number(process.env.BENCH_SAMPLES ?? 300);
const SEED = "0x" + "11".repeat(32);
const DELAY = 20;
const ZERO = ethers.ZeroHash;
const opFor = (sender, signature) => ({ sender, nonce: 0, initCode: "0x", callData: "0x", accountGasLimits: ZERO, preVerificationGas: 0, gasFees: ZERO, paymasterAndData: "0x", signature });
const gasOf = async (txp) => Number((await (await txp).wait()).gasUsed);
const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; return { n: s.length, min: s[0], median: q(0.5), p95: q(0.95), max: s[s.length - 1], mean: Math.round(s.reduce((a, b) => a + b, 0) / s.length) }; };

async function stack() {
  const [deployer, guardian, owner, other] = await ethers.getSigners();
  const pts = derive(SEED);
  const alarm = await (await ethers.getContractFactory("Alarm")).deploy(SEED, 1, DELAY, guardian.address, pts.map((p) => p.qx), pts.map((p) => p.qy), pts.map((p) => p.counter));
  const registry = await (await ethers.getContractFactory("Registry")).deploy(alarm.target);
  const vault = await (await ethers.getContractFactory("VaultValidator")).deploy(alarm.target, registry.target);
  return { deployer, guardian, owner, other, alarm, registry, vault };
}
async function newAccount(vault, owner, seed = wots.generateSeed()) {
  const acct = await (await ethers.getContractFactory("MockAccount")).deploy();
  const dom = wots.domain(31337, vault.target, acct.target);
  const init = ethers.AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [owner.address, wots.publicKeyHash(seed, dom, 0)]);
  const installGas = await gasOf(acct.installModule(1, vault.target, init));
  return { acct, dom, seed, installGas };
}

async function main() {
  const out = { generatedAt: new Date().toISOString(), network: "hardhat (local EVM, cancun)", compiler: "solc 0.8.24, optimizer 200, viaIR", samples: SAMPLES, rows: {} };
  const R = out.rows;

  // 1. WOTS+ verification cost inside the EVM (gas measured with gasleft() around the library call)
  const h = await (await ethers.getContractFactory("contracts/mocks/MockAccount.sol:WOTSHarness")).deploy();
  const dom = wots.domain(31337, ethers.Wallet.createRandom().address, ethers.Wallet.createRandom().address);
  const seed = wots.generateSeed();
  const verify = [];
  for (let i = 0; i < SAMPLES; i++) {
    const msg = ethers.hexlify(ethers.randomBytes(32));
    const t = wots.tweak(dom, i);
    const [ok, used] = await h.verifyGas(t, msg, wots.sign(seed, dom, i, msg), wots.publicKeyHash(seed, dom, i));
    if (!ok) throw new Error("verify failed");
    verify.push(Number(used));
  }
  // the two extremes: an all-zero digest needs the most hashing onchain, all-ff the least
  const ext = {};
  for (const [k, m] of [["worst", ZERO], ["best", "0x" + "ff".repeat(32)]]) {
    const [, used] = await h.verifyGas(wots.tweak(dom, 0), m, wots.sign(seed, dom, 0, m), wots.publicKeyHash(seed, dom, 0));
    ext[k] = Number(used);
  }
  R.wotsVerify = { ...stats(verify), worstCase: ext.worst, bestCase: ext.best, what: "WOTSPlus.verify on a random 32-byte message (library call only)" };

  // 2. Registry
  const s = await stack();
  R.registryCommit = { gas: await gasOf(s.registry.connect(s.owner).commit(ethers.id("a"))), what: "Registry.commit from a plain wallet (first commitment)" };
  R.registryRotate = { gas: await gasOf(s.registry.connect(s.owner).rotate(ethers.id("b"))), what: "Registry.rotate (replace the latest key hash, history kept)" };

  // 3. Vault install, ECDSA before the flip, flip, WOTS after the flip
  const a = await newAccount(s.vault, s.owner);
  R.vaultInstall = { gas: a.installGas, what: "installModule(VaultValidator) on a minimal ERC-7579 account, incl. Registry.commitFor" };
  const op = ethers.id("op-ecdsa");
  R.ecdsaValidate = { gas: await gasOf(a.acct.validate(s.vault.target, opFor(a.acct.target, await s.owner.signMessage(ethers.getBytes(op))), op)), what: "validateUserOp before the flip (ECDSA, EIP-191), tx total incl. 21k base" };
  R.flipSelf = { gas: await gasOf(a.acct.exec(s.vault.target, s.vault.interface.encodeFunctionData("flip"))), what: "flip() called by the account itself" };
  const flipped = [];
  for (let i = 0; i < Math.min(40, SAMPLES); i++) {
    const op2 = ethers.hexlify(ethers.randomBytes(32));
    flipped.push(await gasOf(a.acct.validate(s.vault.target, opFor(a.acct.target, wots.signUserOp(a.seed, a.dom, i, op2).signature), op2)));
  }
  R.wotsValidate = { ...stats(flipped), what: "validateUserOp after the flip (2,176-byte WOTS+ signature, key rotation), tx total incl. 21k base + calldata" };

  // 4. Keeper: flipForMany per account at different batch sizes (after a trip)
  const accts = [];
  for (let i = 0; i < 81; i++) accts.push((await newAccount(s.vault, s.owner)).acct.target);
  await s.alarm.connect(s.guardian).guardianTrip(); // test deployment only: mainnet has no guardian
  const batches = {};
  let at = 0;
  for (const n of [1, 10, 70]) {
    const g = await gasOf(s.vault.connect(s.other).flipForMany(accts.slice(at, at + n)));
    batches[n] = { total: g, perAccount: Math.round(g / n) };
    at += n;
  }
  R.flipForMany = { batches, what: "flipForMany(accounts) by any keeper after the trip" };

  // 5. Alarm claim (test points with known keys; same code path as mainnet)
  const [, guardian, solver] = await ethers.getSigners();
  // full-size keys (top bit set) so the onchain k·G costs what a real claim would
  const ks = CURVES.map((c) => (c.n >> 1n) + BigInt(ethers.hexlify(ethers.randomBytes(16))));
  const P = CURVES.map((c, i) => mul(c, ks[i]));
  const al = await (await ethers.getContractFactory("AlarmTestable")).deploy(SEED, 2, DELAY, guardian.address, P.map((p) => p[0]), P.map((p) => p[1]), [0, 0, 0]);
  const salt = ethers.id("salt");
  R.alarmCommitClaim = { gas: await gasOf(al.connect(solver).commitClaim(await al.claimHash(ks[0], solver.address, salt))), what: "Alarm.commitClaim" };
  const reveal = {};
  for (const t of [0, 1, 2]) {
    if (t > 0) await al.connect(solver).commitClaim(await al.claimHash(ks[t], solver.address, salt));
    await mine(DELAY);
    reveal[CURVES[t].name] = await gasOf(al.connect(solver).revealClaim(t, ks[t], salt));
  }
  R.alarmReveal = { byCurve: reveal, what: "Alarm.revealClaim: onchain k·G check, payout, trip at the threshold" };

  // 6. Off-chain signer speed (Node, this machine)
  const t0 = performance.now(); for (let i = 0; i < 20; i++) wots.publicKeyHash(seed, dom, i); const keygen = (performance.now() - t0) / 20;
  const t1 = performance.now(); for (let i = 0; i < 20; i++) wots.signUserOp(seed, dom, i, ethers.id("x" + i)); const sign = (performance.now() - t1) / 20;
  R.signerMs = { keygen: +keygen.toFixed(2), signUserOp: +sign.toFixed(2), what: "JS signer (lib/wots.js), milliseconds per call on the machine that ran this" };

  R.sizes = { wotsSignature: wots.SIG_LEN, flippedUserOpSignature: wots.FLIPPED_SIG_LEN, ecdsaSignature: 65, chains: wots.CHAINS, hashesPerKeygen: wots.CHAINS * wots.STEPS };

  const dir = path.join(__dirname, "..", "bench");
  fs.mkdirSync(dir, { recursive: true });
  const prev = fs.existsSync(path.join(dir, "bench.json")) ? JSON.parse(fs.readFileSync(path.join(dir, "bench.json"), "utf8")) : {};
  if (prev.entryPoint) out.entryPoint = prev.entryPoint;
  fs.writeFileSync(path.join(dir, "bench.json"), JSON.stringify(out, null, 2) + "\n");
  console.table(Object.fromEntries(Object.entries(R).map(([k, v]) => [k, v.median ?? v.gas ?? JSON.stringify(v.batches || v.byCurve || v)])));
}
main().catch((e) => { console.error(e); process.exit(1); });
