// TESTNET ONLY. Quellkey on REAL ZeroDev Kernel accounts on Robinhood Chain testnet, via the real EntryPoint v0.7:
//   · Kernel v3.0 through the official KernelFactory 0x6723…D22f (already on testnet),
//   · Kernel v3.1 implementation 0xBAC8…4b4D (on testnet) through KernelTestFactory (same logic as the
//     official factory, which is not deployed there).
// Quellkey is the ROOT validator (no other validator). For every op both nonce-key layouts are probed:
//   root   = key 0             (mode 0x00 ‖ type 0x00 ROOT)
//   vtype  = 1<<176 | v<<16    (mode 0x00 ‖ type 0x01 VALIDATOR ‖ address ‖ key 0)
// Uses a separate, freshly deployed Quellkey set, so the public testnet alarm stays armed.
//   npx hardhat run scripts/testnet-kernel.js --network testnet
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");
const wots = require("../lib/wots");
const { derive } = require("./alarm-points");

const EP = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const K30_FACTORY = "0x6723b44Abeec4E71eBE3232BD5B455805baDD22f";
const K31_IMPL = "0xBAC849bB641841b44E965fB01A4Bf5F074f84b4D";
const VGL = 400000n, CGL = 150000n, PVG = 80000n;
const pack = (hi, lo) => ethers.solidityPacked(["uint128", "uint128"], [hi, lo]);
const K = new ethers.Interface([
  "function initialize(bytes21 rootValidator, address hook, bytes validatorData, bytes hookData, bytes[] initConfig)",
  "function execute(bytes32 mode, bytes executionCalldata)",
  "function accountId() view returns (string)",
  "function rootValidator() view returns (bytes21)",
]);
const K30 = new ethers.Interface(["function initialize(bytes21 rootValidator, address hook, bytes validatorData, bytes hookData)"]);
const FAC = new ethers.Interface(["function createAccount(bytes data, bytes32 salt) payable returns (address)", "function getAddress(bytes data, bytes32 salt) view returns (address)"]);
const execCall = (to, data = "0x", value = 0n) => K.encodeFunctionData("execute", [ethers.ZeroHash, ethers.solidityPacked(["address", "uint256", "bytes"], [to, value, data])]);
const step = (s) => console.log("\n==", s);

async function main() {
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 46630n) throw new Error("testnet only");
  const [me] = await ethers.getSigners();
  const startBal = await ethers.provider.getBalance(me.address);
  const ep = await ethers.getContractAt("EntryPoint", EP);
  const fee = (await ethers.provider.getFeeData()).gasPrice;
  const gasFees = pack(fee / 10n || 1n, fee * 3n);
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const out = { note: "TESTNET ONLY. Kernel compat run; seeds control testnet dust.", accounts: {} };
  const file = path.join(__dirname, "..", "deployments", "kernel-46630.json");
  const save = () => fs.writeFileSync(file, JSON.stringify(out, null, 2));

  step("Quellkey set (separate)");
  const seedA = ethers.hexlify(ethers.randomBytes(32)), pts = derive(seedA);
  const alarm = await (await ethers.getContractFactory("Alarm")).deploy(seedA, 1, 20, me.address, pts.map((p) => p.qx), pts.map((p) => p.qy), pts.map((p) => p.counter));
  await alarm.waitForDeployment();
  const registry = await (await ethers.getContractFactory("Registry")).deploy(alarm.target); await registry.waitForDeployment();
  const vault = await (await ethers.getContractFactory("VaultValidator")).deploy(alarm.target, registry.target); await vault.waitForDeployment();
  out.contracts = { alarm: alarm.target, registry: registry.target, vault: vault.target };
  console.log(out.contracts);
  const v = BigInt(vault.target);
  const LAYOUTS = { root: 0n, vtype: (1n << 176n) | (v << 16n) };

  step("Kernel v3.1 test factory");
  const k31f = await (await ethers.getContractFactory("KernelTestFactory")).deploy(K31_IMPL); await k31f.waitForDeployment();
  console.log("KernelTestFactory", k31f.target, "→ impl", K31_IMPL);
  out.contracts.kernel31Factory = k31f.target;

  const rootId = ethers.concat(["0x01", vault.target]); // VALIDATION_TYPE_VALIDATOR ‖ address
  const kinds = [
    { name: "kernel-v3.0", factory: K30_FACTORY, init: (od) => K30.encodeFunctionData("initialize", [rootId, ethers.ZeroAddress, od, "0x"]) },
    { name: "kernel-v3.1", factory: k31f.target, init: (od) => K.encodeFunctionData("initialize", [rootId, ethers.ZeroAddress, od, "0x", []]) },
  ];

  const accts = [];
  for (const k of kinds) {
    step(`${k.name}: create account + set backup key`);
    const owner = ethers.Wallet.createRandom();
    const data = k.init(coder.encode(["address", "bytes32"], [owner.address, ethers.ZeroHash]));
    const salt = ethers.id(`quellkey-${k.name}-${Date.now()}`);
    const fac = new ethers.Contract(k.factory, FAC, me);
    const account = await fac.getFunction("getAddress(bytes,bytes32)")(data, salt);
    const initCode = ethers.concat([k.factory, FAC.encodeFunctionData("createAccount", [data, salt])]);
    const dom = wots.domain(chainId, vault.target, account);
    const seed = wots.generateSeed();
    await (await me.sendTransaction({ to: account, value: ethers.parseEther("0.0015") })).wait();
    const a = { ...k, owner, account, dom, seed, initCode, layout: null, results: {} };
    accts.push(a);
    out.accounts[k.name] = { account, owner: owner.address, ownerKey: owner.privateKey, seed, results: a.results };
    save();
    console.log("account", account);

    const op0 = await opWith(a, execCall(vault.target, vault.interface.encodeFunctionData("resetBackupKey", [wots.publicKeyHash(seed, dom, 0)])), initCode, "ecdsa", 0);
    await sendOp(a, op0, "deploy + resetBackupKey");
    const kd = new ethers.Contract(account, K, me);
    console.log("accountId", await kd.accountId(), "· rootValidator", await kd.rootValidator());
    console.log("backup key set:", (await vault.accountData(account)).pqKeyHash === wots.publicKeyHash(seed, dom, 0), "· isModuleInstalled via registry path ok");

    const op1 = await opWith(a, execCall(me.address, "0x", ethers.parseEther("0.0001")), "0x", "ecdsa", 0);
    await sendOp(a, op1, "ECDSA transfer");
  }

  step("trip + flip both");
  await (await alarm.guardianTrip()).wait();
  await (await vault.flipForMany(accts.map((a) => a.account))).wait();
  for (const a of accts) console.log(a.name, "flipped", await vault.isFlipped(a.account));

  for (const a of accts) {
    step(`${a.name}: after the flip`);
    const e = await opWith(a, execCall(me.address, "0x", ethers.parseEther("0.0001")), "0x", "ecdsa", 0, true);
    a.results.ecdsaAfterFlip = e.refused ? `refused: ${e.reason}` : "NOT REFUSED";
    console.log("ECDSA after flip:", a.results.ecdsaAfterFlip);
    const w0 = await opWith(a, execCall(me.address, "0x", ethers.parseEther("0.0001")), "0x", "wots", 0);
    await sendOp(a, w0, "WOTS index 0");
    const w1 = await opWith(a, execCall(me.address, "0x", ethers.parseEther("0.0003")), "0x", "wots", 1);
    await sendOp(a, w1, "WOTS index 1");
    const r = await opWith(a, execCall(me.address, "0x", ethers.parseEther("0.0001")), "0x", "wots", 1, true);
    a.results.reusedIndex = r.refused ? `refused: ${r.reason}` : "NOT REFUSED";
    a.results.keyIndex = Number(await vault.keyIndexOf(a.account));
    console.log("reused index 1:", a.results.reusedIndex, "· keyIndex", a.results.keyIndex);
    save();
  }

  // Builds an op, signs it, and probes the nonce-key layouts (first one that passes simulation wins and is kept).
  async function opWith(a, callData, initCode, how, idx, expectRefusal = false) {
    const tries = a.layout ? [a.layout] : Object.keys(LAYOUTS);
    let last, firstOk = null;
    a.results.probe = a.results.probe || {};
    for (const lay of tries) {
      const op = { sender: a.account, nonce: await ep.getNonce(a.account, LAYOUTS[lay]), initCode, callData, accountGasLimits: pack(VGL, CGL), preVerificationGas: PVG, gasFees, paymasterAndData: "0x", signature: "0x" };
      const h = await ep.getUserOpHash(op);
      op.signature = how === "ecdsa" ? await a.owner.signMessage(ethers.getBytes(h)) : wots.signUserOp(a.seed, a.dom, idx, h).signature;
      try {
        await ep.handleOps.staticCall([op], me.address);
        if (expectRefusal) return { refused: false };
        if (a.layout) return op;
        a.results.probe[lay] = "ok"; console.log(`  layout ${lay}: works`);
        if (!firstOk) firstOk = { lay, op };
      } catch (e) {
        let reason = e.shortMessage || e.message;
        try { const d = ep.interface.parseError(e.data); reason = `${d.name}(${d.args.map(String).join(", ")})`; } catch {}
        if (expectRefusal) return { refused: true, reason };
        if (!a.layout) a.results.probe[lay] = reason;
        console.log(`  layout ${lay} refused: ${reason}`);
        last = reason;
      }
    }
    if (firstOk) { a.layout = firstOk.lay; a.results.layout = firstOk.lay; return firstOk.op; }
    throw new Error(`${a.name}: no nonce layout works (${last})`);
  }
  async function sendOp(a, op, label) {
    const tx = await ep.handleOps([op], me.address);
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => { try { return ep.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "UserOperationEvent");
    if (!ev || !ev.args.success) throw new Error(`${a.name} ${label}: failed (tx ${tx.hash})`);
    a.results[label] = { gas: Number(ev.args.actualGasUsed), tx: tx.hash };
    console.log(`${label}: ok · gas ${ev.args.actualGasUsed} · ${tx.hash}`);
    save();
  }

  console.log(`\nDONE · spent ${ethers.formatEther(startBal - (await ethers.provider.getBalance(me.address)))} ETH`);
}
main().catch((e) => { console.error(e); process.exit(1); });
