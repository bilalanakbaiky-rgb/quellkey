// Compatibility: the real ERC-4337 v0.7 EntryPoint + the ERC-7579 reference account (MSAAdvanced),
// driven through handleOps exactly as a bundler would. Also checks the ERC-7562 validation rules
// (banned opcodes, storage access) on a trace of EntryPointSimulations.simulateValidation.
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const wots = require("../lib/wots");
const { derive } = require("../scripts/alarm-points");

const EP = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const SEED = "0x" + "22".repeat(32);
const coder = ethers.AbiCoder.defaultAbiCoder();
const pack = (hi, lo) => ethers.solidityPacked(["uint128", "uint128"], [hi, lo]);

// verification gas: ECDSA path is small; the WOTS path needs ~100k for the hash chains plus the account
const VGL = 400_000n, CGL = 200_000n, PVG = 60_000n;

async function putEntryPoint(name) {
  const f = await ethers.getContractFactory(name);
  const tmp = await f.deploy();
  await network.provider.send("hardhat_setCode", [EP, await ethers.provider.getCode(tmp.target)]);
  // EntryPoint creates its SenderCreator as its first CREATE; the simulation code expects it at the
  // address that CREATE would give from the canonical EntryPoint address, so put a copy there too.
  const madeBy = ethers.getCreateAddress({ from: tmp.target, nonce: 1 });
  await network.provider.send("hardhat_setCode", [ethers.getCreateAddress({ from: EP, nonce: 1 }), await ethers.provider.getCode(madeBy)]);
  return ethers.getContractAt(name, EP);
}

async function stack() {
  const [deployer, guardian, owner, other, bundler] = await ethers.getSigners();
  const ep = await putEntryPoint("EntryPoint");
  const pts = derive(SEED);
  const alarm = await (await ethers.getContractFactory("Alarm")).deploy(SEED, 1, 20, guardian.address, pts.map((p) => p.qx), pts.map((p) => p.qy), pts.map((p) => p.counter));
  const registry = await (await ethers.getContractFactory("Registry")).deploy(alarm.target);
  const vault = await (await ethers.getContractFactory("VaultValidator")).deploy(alarm.target, registry.target);
  const impl = await (await ethers.getContractFactory("MSAAdvanced")).deploy();
  const factory = await (await ethers.getContractFactory("MSAFactory")).deploy(impl.target);
  const bootstrap = await (await ethers.getContractFactory("Bootstrap")).deploy();
  const target = await (await ethers.getContractFactory("Target")).deploy();
  const { chainId } = await ethers.provider.getNetwork();
  return { deployer, guardian, owner, other, bundler, ep, alarm, registry, vault, impl, factory, bootstrap, target, chainId };
}

/** initCode that deploys an MSAAdvanced with the VaultValidator as its only validator. */
async function accountInit(s, owner, pqKeyHash, salt = ethers.ZeroHash) {
  const installData = coder.encode(["address", "bytes32"], [owner, pqKeyHash]);
  const init = await s.bootstrap._getInitMSACalldata([{ module: s.vault.target, data: installData }], [], { module: ethers.ZeroAddress, data: "0x" }, []);
  const address = await s.factory.getFunction("getAddress(bytes32,bytes)")(salt, init);
  const initCode = ethers.concat([s.factory.target, s.factory.interface.encodeFunctionData("createAccount", [salt, init])]);
  return { address, initCode };
}

const MSA = new ethers.Interface(["function execute(bytes32 mode, bytes executionCalldata)"]);
/** ERC-7579 single call, default exec type: mode = 0, data = target ‖ value ‖ callData */
const execCall = (to, data, value = 0n) => MSA.encodeFunctionData("execute", [ethers.ZeroHash, ethers.solidityPacked(["address", "uint256", "bytes"], [to, value, data])]);

async function buildOp(s, sender, callData, initCode = "0x") {
  // the reference account picks the validator from the top 20 bytes of the nonce key
  const key = BigInt(s.vault.target) << 32n;
  const nonce = await s.ep.getNonce(sender, key);
  return {
    sender, nonce, initCode, callData,
    accountGasLimits: pack(VGL, CGL), preVerificationGas: PVG,
    gasFees: pack(1_000_000_000n, 2_000_000_000n), paymasterAndData: "0x", signature: "0x",
  };
}
const ecdsaSign = (wallet, h) => wallet.signMessage(ethers.getBytes(h));

async function send(s, op) {
  const tx = await s.ep.connect(s.bundler).handleOps([op], s.bundler.address, { gasLimit: 3_000_000 });
  const rc = await tx.wait();
  const ev = rc.logs.map((l) => { try { return s.ep.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "UserOperationEvent");
  return { rc, ev };
}

describe("ERC-4337 v0.7 + ERC-7579 reference account", function () {
  this.timeout(120_000);

  it("full life: counterfactual deploy, set backup, ECDSA ops, trip, flip, WOTS ops, replay refused", async () => {
    const s = await stack();
    const ownerW = ethers.Wallet.createRandom();

    // 1. deploy in the first userOp with the module installed in initCode WITHOUT a backup key
    //    (the factory hashes the init data into the address, so the key cannot be known yet),
    //    and set the backup key in the same op.
    const { address, initCode } = await accountInit(s, ownerW.address, ethers.ZeroHash);
    const dom = wots.domain(s.chainId, s.vault.target, address);
    const seed = wots.generateSeed();
    const pk0 = wots.publicKeyHash(seed, dom, 0);
    await s.deployer.sendTransaction({ to: address, value: ethers.parseEther("1") }); // prefund

    const setKey = execCall(s.vault.target, s.vault.interface.encodeFunctionData("resetBackupKey", [pk0]));
    let op = await buildOp(s, address, setKey, initCode);
    op.signature = await ecdsaSign(ownerW, await s.ep.getUserOpHash(op));
    let r = await send(s, op);
    expect(r.ev.args.success).to.equal(true);
    expect((await s.vault.accountData(address)).pqKeyHash).to.equal(pk0);
    expect((await s.registry.recordOf(address)).first).to.equal(pk0);
    expect(await s.vault.isInitialized(address)).to.equal(true);
    console.log("      deploy + set backup key: actualGasUsed", r.ev.args.actualGasUsed.toString());

    // 2. ordinary ECDSA op before the flip
    op = await buildOp(s, address, execCall(s.target.target, s.target.interface.encodeFunctionData("hit")));
    op.signature = await ecdsaSign(ownerW, await s.ep.getUserOpHash(op));
    r = await send(s, op);
    expect(r.ev.args.success).to.equal(true);
    expect(await s.target.hits()).to.equal(1n);
    expect(await s.target.lastCaller()).to.equal(address);

    // 3. alarm trips; a keeper flips the account
    await s.alarm.connect(s.guardian).guardianTrip();
    await s.vault.connect(s.other).flipForMany([address]);
    expect(await s.vault.isFlipped(address)).to.equal(true);

    // 4. ECDSA is now refused by the EntryPoint (AA24 signature error)
    op = await buildOp(s, address, execCall(s.target.target, s.target.interface.encodeFunctionData("hit")));
    op.signature = await ecdsaSign(ownerW, await s.ep.getUserOpHash(op));
    await expect(s.ep.connect(s.bundler).handleOps([op], s.bundler.address, { gasLimit: 3_000_000 }))
      .to.be.revertedWithCustomError(s.ep, "FailedOp").withArgs(0, "AA24 signature error");

    // 5. WOTS op, key index 0 → 1
    const h1 = await s.ep.getUserOpHash(op);
    const sig1 = wots.signUserOp(seed, dom, 0, h1);
    const op1 = { ...op, signature: sig1.signature };
    r = await send(s, op1);
    expect(r.ev.args.success).to.equal(true);
    expect(await s.target.hits()).to.equal(2n);
    expect(await s.vault.keyIndexOf(address)).to.equal(1n);
    console.log("      flipped WOTS userOp: actualGasUsed", r.ev.args.actualGasUsed.toString(), "· signature bytes", ethers.getBytes(sig1.signature).length);

    // 6. the same signed op cannot be replayed (nonce used; and the key moved on)
    await expect(s.ep.connect(s.bundler).handleOps([op1], s.bundler.address, { gasLimit: 3_000_000 })).to.be.revertedWithCustomError(s.ep, "FailedOp");

    // 7. next op with key index 1 → 2
    const op2 = await buildOp(s, address, execCall(s.target.target, s.target.interface.encodeFunctionData("hit")));
    op2.signature = wots.signUserOp(seed, dom, 1, await s.ep.getUserOpHash(op2)).signature;
    r = await send(s, op2);
    expect(r.ev.args.success).to.equal(true);
    expect(await s.vault.keyIndexOf(address)).to.equal(2n);

    // 8. an old-index signature for a fresh op is refused
    const op3 = await buildOp(s, address, execCall(s.target.target, s.target.interface.encodeFunctionData("hit")));
    op3.signature = wots.signUserOp(seed, dom, 1, await s.ep.getUserOpHash(op3)).signature;
    await expect(s.ep.connect(s.bundler).handleOps([op3], s.bundler.address, { gasLimit: 3_000_000 }))
      .to.be.revertedWithCustomError(s.ep, "FailedOp").withArgs(0, "AA24 signature error");
  });

  it("an account installed without a backup key is never flipped", async () => {
    const s = await stack();
    const ownerW = ethers.Wallet.createRandom();
    const { address, initCode } = await accountInit(s, ownerW.address, ethers.ZeroHash, ethers.id("no-key"));
    await s.deployer.sendTransaction({ to: address, value: ethers.parseEther("1") });
    const op = await buildOp(s, address, execCall(s.target.target, s.target.interface.encodeFunctionData("hit")), initCode);
    op.signature = await ecdsaSign(ownerW, await s.ep.getUserOpHash(op));
    expect((await send(s, op)).ev.args.success).to.equal(true);
    await s.alarm.connect(s.guardian).guardianTrip();
    await s.vault.flipForMany([address]); // skipped, no revert
    expect(await s.vault.isFlipped(address)).to.equal(false);
    await expect(s.vault.flipFor(address)).to.be.revertedWithCustomError(s.vault, "NoBackupKey");
    // and once tripped, a key can no longer be added (the Registry is closed)
    const late = await buildOp(s, address, execCall(s.vault.target, s.vault.interface.encodeFunctionData("resetBackupKey", [ethers.id("late")])));
    late.signature = await ecdsaSign(ownerW, await s.ep.getUserOpHash(late));
    expect((await send(s, late)).ev.args.success).to.equal(false);
  });

  it("the module rejects a call that does not come from the account (mempool griefing)", async () => {
    const s = await stack();
    const ownerW = ethers.Wallet.createRandom();
    const { address, initCode } = await accountInit(s, ownerW.address, ethers.ZeroHash, ethers.id("grief"));
    await s.deployer.sendTransaction({ to: address, value: ethers.parseEther("1") });
    const op = await buildOp(s, address, "0x", initCode);
    op.signature = await ecdsaSign(ownerW, await s.ep.getUserOpHash(op));
    expect(await s.vault.connect(s.other).validateUserOp.staticCall(op, await s.ep.getUserOpHash(op))).to.equal(1n);
  });
});

// ------------------------------------------------------------------ ERC-7562 trace check

const BANNED = new Set(["GASPRICE", "GASLIMIT", "DIFFICULTY", "PREVRANDAO", "TIMESTAMP", "BASEFEE", "BLOCKHASH", "NUMBER", "SELFBALANCE", "BALANCE", "ORIGIN", "CREATE", "COINBASE", "SELFDESTRUCT", "BLOBHASH", "BLOBBASEFEE", "INVALID"]);
const CALLS = new Set(["CALL", "STATICCALL", "DELEGATECALL", "CALLCODE"]);
const hex = (v) => "0x" + BigInt("0x" + String(v).replace(/^0x/, "")).toString(16).padStart(40, "0").slice(-40);
const slotOf = (v) => BigInt("0x" + String(v).replace(/^0x/, ""));

/**
 * Walks structLogs, tracking which contract's code runs and whose storage it touches.
 * Returns findings: banned opcodes outside the EntryPoint, GAS not followed by a call, and storage access
 * outside the account's associated slots in contracts other than the account and the EntryPoint.
 */
function checkRules(structLogs, { sender, associated, readOnly }) {
  const findings = [];
  const writes = new Set();
  const frames = [{ code: EP.toLowerCase(), storage: EP.toLowerCase() }];
  let creates = 0;
  for (let i = 0; i < structLogs.length; i++) {
    const st = structLogs[i];
    while (frames.length > st.depth) frames.pop();
    const f = frames[frames.length - 1];
    const op = st.op;
    const inEP = f.code === EP.toLowerCase();
    if (!inEP && BANNED.has(op)) findings.push(`banned ${op} in ${f.code}`);
    if (!inEP && op === "GAS" && !CALLS.has(structLogs[i + 1]?.op)) findings.push(`GAS not followed by a call in ${f.code}`);
    if (op === "SLOAD" || op === "SSTORE") {
      const slot = slotOf(st.stack[st.stack.length - 1]);
      const who = f.storage;
      if (op === "SSTORE") writes.add(who);
      if (who !== EP.toLowerCase() && who !== sender.toLowerCase()) {
        const ok = (associated[who] || []).some((b) => slot >= b && slot <= b + 128n);
        const ro = readOnly.includes(who) && op === "SLOAD";
        if (!ok && !ro) findings.push(`${op} slot 0x${slot.toString(16)} in ${who}`);
      }
    }
    const next = structLogs[i + 1];
    if (next && next.depth === st.depth + 1) {
      if (CALLS.has(op)) {
        const to = hex(st.stack[st.stack.length - 2]);
        frames.push({ code: to, storage: op === "DELEGATECALL" || op === "CALLCODE" ? f.storage : to });
      } else if (op === "CREATE2" || op === "CREATE") {
        creates++;
        frames.push({ code: sender.toLowerCase(), storage: sender.toLowerCase() });
      } else {
        frames.push({ code: "unknown", storage: "unknown" });
      }
    }
  }
  if (creates > 1) findings.push(`${creates} contract creations`);
  return { findings, writes };
}

describe("ERC-7562 validation rules (trace of simulateValidation)", function () {
  this.timeout(300_000);

  async function traceValidation(s, op) {
    await putEntryPoint("EntryPointSimulations"); // same storage, simulation code
    const sim = await ethers.getContractAt("EntryPointSimulations", EP);
    const tx = await sim.connect(s.bundler).simulateValidation(op, { gasLimit: 5_000_000 });
    await tx.wait();
    const trace = await network.provider.send("debug_traceTransaction", [tx.hash, { disableMemory: true, disableStorage: true }]);
    return trace.structLogs;
  }

  function associatedFor(s, account) {
    const base = (slot) => BigInt(ethers.keccak256(coder.encode(["address", "uint256"], [account, slot])));
    return {
      [s.vault.target.toLowerCase()]: [base(0)], // VaultValidator._accounts[account]
      [s.registry.target.toLowerCase()]: [base(0)], // Registry._records[account]
    };
  }

  it("deploy with the backup key in initCode (Registry write in validation) follows the rules", async () => {
    const s = await stack();
    const ownerW = ethers.Wallet.createRandom();
    // any non-zero key hash exercises the Registry path; its value does not matter here
    const { address, initCode } = await accountInit(s, ownerW.address, ethers.id("key"), ethers.id("rules-1"));
    await s.deployer.sendTransaction({ to: address, value: ethers.parseEther("1") });
    const op = await buildOp(s, address, "0x", initCode);
    op.signature = await ecdsaSign(ownerW, await s.ep.getUserOpHash(op));
    const logs = await traceValidation(s, op);
    const { findings, writes } = checkRules(logs, { sender: address, associated: associatedFor(s, address), readOnly: [s.alarm.target.toLowerCase()] });
    expect(findings, findings.join("\n")).to.deep.equal([]);
    expect(logs.some((l) => l.op === "CREATE2")).to.equal(true); // the trace really covered the deployment
    expect(writes.has(s.registry.target.toLowerCase())).to.equal(true); // … the Registry write
    expect(writes.has(s.vault.target.toLowerCase())).to.equal(true); // … and the module's own write
  });

  it("a flipped account's WOTS validation follows the rules", async () => {
    const s = await stack();
    const ownerW = ethers.Wallet.createRandom();
    const { address, initCode } = await accountInit(s, ownerW.address, ethers.ZeroHash, ethers.id("rules-2"));
    await s.deployer.sendTransaction({ to: address, value: ethers.parseEther("1") });
    const dom = wots.domain(s.chainId, s.vault.target, address);
    const seed = wots.generateSeed();
    let op = await buildOp(s, address, execCall(s.vault.target, s.vault.interface.encodeFunctionData("resetBackupKey", [wots.publicKeyHash(seed, dom, 0)])), initCode);
    op.signature = await ecdsaSign(ownerW, await s.ep.getUserOpHash(op));
    expect((await send(s, op)).ev.args.success).to.equal(true);
    await s.alarm.connect(s.guardian).guardianTrip();
    await s.vault.flipForMany([address]);

    op = await buildOp(s, address, execCall(s.target.target, s.target.interface.encodeFunctionData("hit")));
    op.signature = wots.signUserOp(seed, dom, 0, await s.ep.getUserOpHash(op)).signature;
    const logs = await traceValidation(s, op);
    const { findings, writes } = checkRules(logs, { sender: address, associated: associatedFor(s, address), readOnly: [s.alarm.target.toLowerCase()] });
    expect(findings, findings.join("\n")).to.deep.equal([]);
    expect(logs.filter((l) => l.op === "KECCAK256").length).to.be.gt(200); // the hash chains really ran
    expect(writes.has(s.vault.target.toLowerCase())).to.equal(true); // the key rotation was written
  });

  it("the rule checker itself catches a banned opcode (sanity)", () => {
    const fake = [
      { depth: 1, op: "CALL", stack: ["0x0", "0x0", "0x0", "0x0", "0x0", "0x" + "ab".repeat(20), "0x0"] },
      { depth: 2, op: "TIMESTAMP", stack: [] },
      { depth: 2, op: "SSTORE", stack: ["0x1", "0x5"] },
    ];
    const { findings: f } = checkRules(fake, { sender: "0x" + "cd".repeat(20), associated: {}, readOnly: [] });
    expect(f.some((x) => x.startsWith("banned TIMESTAMP"))).to.equal(true);
    expect(f.some((x) => x.startsWith("SSTORE"))).to.equal(true);
  });
});
