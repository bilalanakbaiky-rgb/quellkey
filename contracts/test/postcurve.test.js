const { expect } = require("chai");
const { ethers } = require("hardhat");
const { mine } = require("@nomicfoundation/hardhat-network-helpers");
const wots = require("../lib/wots");
const { derive } = require("../scripts/alarm-points");
const { CURVES, mul } = require("../scripts/curves");

const SEED = "0x" + "11".repeat(32);
const DELAY = 20;
const ZERO = ethers.ZeroHash;

const randDom = () => wots.domain(4663, ethers.Wallet.createRandom().address, ethers.Wallet.createRandom().address);

function opFor(sender, signature) {
  return { sender, nonce: 0, initCode: "0x", callData: "0x", accountGasLimits: ZERO, preVerificationGas: 0, gasFees: ZERO, paymasterAndData: "0x", signature };
}

async function deployReal(guardian) {
  const pts = derive(SEED);
  const Alarm = await ethers.getContractFactory("Alarm");
  return Alarm.deploy(SEED, 1, DELAY, guardian, pts.map((p) => p.qx), pts.map((p) => p.qy), pts.map((p) => p.counter));
}

async function deployStack() {
  const [deployer, guardian, owner, other, keeper] = await ethers.getSigners();
  const alarm = await deployReal(guardian.address);
  const registry = await (await ethers.getContractFactory("Registry")).deploy(alarm.target);
  const vault = await (await ethers.getContractFactory("VaultValidator")).deploy(alarm.target, registry.target);
  return { deployer, guardian, owner, other, keeper, alarm, registry, vault };
}

describe("WOTS+ JS ↔ Solidity", () => {
  it("tweak, recovery and gas agree", async () => {
    const h = await (await ethers.getContractFactory("WOTSHarness")).deploy();
    const dom = randDom();
    const seed = wots.generateSeed();
    expect(await h.tweak(dom.chainId, dom.verifier, dom.account, 7)).to.equal(wots.tweak(dom, 7));
    for (let n = 0; n < 3; n++) {
      const msg = ethers.hexlify(ethers.randomBytes(32));
      const sig = wots.sign(seed, dom, n, msg);
      const pk = wots.publicKeyHash(seed, dom, n);
      expect(wots.recover(dom, n, msg, sig)).to.equal(pk);
      expect(await h.recover(wots.tweak(dom, n), msg, sig)).to.equal(pk);
      const [ok, used] = await h.verifyGas(wots.tweak(dom, n), msg, sig, pk);
      expect(ok).to.equal(true);
      if (n === 0) console.log("      WOTS verify gas:", used.toString());
    }
  });

  it("a wrong message or tampered chain gives a different key", async () => {
    const dom = randDom();
    const seed = wots.generateSeed();
    const msg = ethers.hexlify(ethers.randomBytes(32));
    const sig = wots.sign(seed, dom, 0, msg);
    const pk = wots.publicKeyHash(seed, dom, 0);
    expect(wots.recover(dom, 0, ethers.hexlify(ethers.randomBytes(32)), sig)).to.not.equal(pk);
    const bad = ethers.getBytes(sig); bad[100] ^= 1;
    expect(wots.recover(dom, 0, msg, bad)).to.not.equal(pk);
    expect(wots.recover(dom, 1, msg, sig)).to.not.equal(pk); // different key index
  });

  it("the same seed gives unrelated keys on another chain, verifier or account", () => {
    const dom = randDom(), seed = wots.generateSeed();
    const pk = wots.publicKeyHash(seed, dom, 0);
    expect(wots.publicKeyHash(seed, { ...dom, chainId: dom.chainId + 1n }, 0)).to.not.equal(pk);
    expect(wots.publicKeyHash(seed, { ...dom, verifier: ethers.Wallet.createRandom().address }, 0)).to.not.equal(pk);
    expect(wots.publicKeyHash(seed, { ...dom, account: ethers.Wallet.createRandom().address }, 0)).to.not.equal(pk);
    expect(() => wots.publicKeyHash(seed, dom.account, 0)).to.throw(); // old (account-only) call shape refused
  });

  it("checksum digits are correct at the extremes", () => {
    expect(wots.digits(ZERO).slice(64)).to.deep.equal([3, 12, 0]); // 960 = 0x3c0
    expect(wots.digits("0x" + "ff".repeat(32)).slice(64)).to.deep.equal([0, 0, 0]);
  });
});

describe("Curve math", () => {
  it("Solidity k·G matches JS on all three curves", async () => {
    const h = await (await ethers.getContractFactory("CurveHarness")).deploy();
    for (const c of CURVES) {
      for (const k of [1n, 2n, 3n, 0xdeadbeefn, c.n - 1n, BigInt(ethers.hexlify(ethers.randomBytes(16)))]) {
        const [x, y, inf] = await h.mulG(c.p, c.a, c.b, c.gx, c.gy, c.n, k);
        const P = mul(c, k);
        expect(inf).to.equal(false);
        expect(x).to.equal(P[0]);
        expect(y).to.equal(P[1]);
      }
      const [, , inf] = await h.mulG(c.p, c.a, c.b, c.gx, c.gy, c.n, c.n);
      expect(inf).to.equal(true);
    }
  });
});

describe("Alarm", () => {
  it("accepts hash-derived points and rejects planted ones", async () => {
    const [, g] = await ethers.getSigners();
    const alarm = await deployReal(g.address);
    expect(await alarm.tripped()).to.equal(false);
    const t2 = await alarm.getTier(2);
    expect(t2.counter).to.equal(1n); // tier 2 needed a non-residue proof
    const pts = derive(SEED);
    const Alarm = await ethers.getContractFactory("Alarm");
    const k = 12345n, P = mul(CURVES[0], k);
    const qx = pts.map((p) => p.qx), qy = pts.map((p) => p.qy), ct = pts.map((p) => p.counter);
    await expect(Alarm.deploy(SEED, 1, DELAY, g.address, [P[0], qx[1], qx[2]], [P[1], qy[1], qy[2]], ct)).to.be.revertedWithCustomError(Alarm, "BadDerivation");
    // the other square root is rejected
    const c1 = CURVES[1];
    await expect(Alarm.deploy(SEED, 1, DELAY, g.address, qx, [qy[0], c1.p - BigInt(qy[1]), qy[2]], ct)).to.be.revertedWithCustomError(Alarm, "BadDerivation");
    // skipping past a valid counter is rejected (tier 0 counter 0 is valid)
    await expect(Alarm.deploy(SEED, 1, DELAY, g.address, qx, qy, [1, ct[1], ct[2]])).to.be.revertedWithCustomError(Alarm, "BadDerivation");
    await expect(Alarm.deploy(SEED, 3, DELAY, g.address, qx, qy, ct)).to.be.revertedWithCustomError(Alarm, "BadThreshold");
    await expect(Alarm.deploy(SEED, 1, DELAY, ethers.ZeroAddress, qx, qy, ct)).to.be.revertedWithCustomError(Alarm, "ZeroGuardian");
  });

  async function testable() {
    const [deployer, guardian, solver, thief] = await ethers.getSigners();
    const ks = [777n, 888n, 999n];
    const P = CURVES.map((c, i) => mul(c, ks[i]));
    const alarm = await (await ethers.getContractFactory("AlarmTestable")).deploy(SEED, 1, DELAY, guardian.address, P.map((p) => p[0]), P.map((p) => p[1]), [0, 0, 0]);
    return { deployer, guardian, solver, thief, ks, alarm };
  }

  it("commit → reveal pays the bounty; tier 0 does not trip, tier 1 does", async () => {
    const { solver, thief, ks, alarm } = await testable();
    await alarm.fund(0, { value: ethers.parseEther("1") });
    await alarm.fund(1, { value: ethers.parseEther("2") });
    expect(await alarm.totalBounty()).to.equal(ethers.parseEther("3"));
    const salt = ethers.hexlify(ethers.randomBytes(32));

    const h0 = await alarm.claimHash(ks[0], solver.address, salt);
    await alarm.connect(solver).commitClaim(h0);
    await expect(alarm.connect(solver).revealClaim(0, ks[0], salt)).to.be.revertedWithCustomError(alarm, "RevealTooEarly");
    await mine(DELAY);
    // a copier cannot reuse the solver's commitment
    await expect(alarm.connect(thief).revealClaim(0, ks[0], salt)).to.be.revertedWithCustomError(alarm, "NoCommit");
    await expect(alarm.connect(solver).revealClaim(0, ks[0], salt)).to.changeEtherBalance(solver, ethers.parseEther("1"));
    expect(await alarm.tripped()).to.equal(false);
    await expect(alarm.fund(0, { value: 1 })).to.be.revertedWithCustomError(alarm, "TierAlreadyBroken");

    // wrong key
    const hw = await alarm.claimHash(ks[1] + 1n, solver.address, salt);
    await alarm.connect(solver).commitClaim(hw);
    await mine(DELAY);
    await expect(alarm.connect(solver).revealClaim(1, ks[1] + 1n, salt)).to.be.revertedWithCustomError(alarm, "WrongKey");

    const h1 = await alarm.claimHash(ks[1], solver.address, salt);
    await alarm.connect(solver).commitClaim(h1);
    await mine(DELAY);
    await expect(alarm.connect(solver).revealClaim(1, ks[1], salt)).to.emit(alarm, "Tripped");
    expect(await alarm.tripped()).to.equal(true);
    expect(await alarm.trippedAtBlock()).to.be.gt(0n);
  });

  it("rejects k = 0 and k ≥ n", async () => {
    const { solver, alarm } = await testable();
    const salt = ZERO;
    for (const k of [0n, CURVES[0].n]) {
      await alarm.connect(solver).commitClaim(await alarm.claimHash(k, solver.address, salt));
      await mine(DELAY);
      await expect(alarm.connect(solver).revealClaim(0, k, salt)).to.be.revertedWithCustomError(alarm, "InvalidScalar");
    }
  });

  it("guardian trips once; nobody else can", async () => {
    const { guardian, thief, alarm } = await testable();
    await expect(alarm.connect(thief).guardianTrip()).to.be.revertedWithCustomError(alarm, "NotGuardian");
    await expect(alarm.connect(guardian).guardianTrip()).to.emit(alarm, "Tripped").withArgs(await ethers.provider.getBlockNumber() + 1, 255, true);
    expect(await alarm.guardianUsed()).to.equal(true);
    await expect(alarm.connect(guardian).guardianTrip()).to.be.revertedWithCustomError(alarm, "AlreadyTripped");
  });
});

describe("Registry", () => {
  it("append-only record; closes when tripped", async () => {
    const { owner, guardian, alarm, registry } = await deployStack();
    const a = ethers.id("a"), b = ethers.id("b");
    await expect(registry.connect(owner).rotate(a)).to.be.revertedWithCustomError(registry, "NoCommitment");
    await expect(registry.connect(owner).commit(ZERO)).to.be.revertedWithCustomError(registry, "ZeroHash");
    await expect(registry.connect(owner).commit(a)).to.emit(registry, "Committed").withArgs(owner.address, a, 0, owner.address);
    await expect(registry.connect(owner).commit(b)).to.be.revertedWithCustomError(registry, "AlreadyCommitted");
    await expect(registry.connect(owner).rotate(b)).to.emit(registry, "Committed").withArgs(owner.address, b, 1, owner.address);
    const [h, count] = await registry.commitmentOf(owner.address);
    expect(h).to.equal(b);
    expect(count).to.equal(2n);
    const r = await registry.recordOf(owner.address);
    expect(r.first).to.equal(a); // the first entry is never overwritten
    expect(r.latest).to.equal(b);
    await alarm.connect(guardian).guardianTrip();
    await expect(registry.connect(owner).rotate(a)).to.be.revertedWithCustomError(registry, "AlarmTripped");
    expect(await registry.countOf(owner.address)).to.equal(2n);
  });

  it("commitFor only from a validator installed on the account", async () => {
    const { other, registry } = await deployStack();
    const acct = await (await ethers.getContractFactory("MockAccount")).deploy();
    await expect(registry.connect(other).commitFor(acct.target, ethers.id("x"))).to.be.revertedWithCustomError(registry, "NotInstalledValidator");
    await expect(registry.connect(other).commitFor(other.address, ethers.id("x"))).to.be.revertedWithCustomError(registry, "NotInstalledValidator"); // EOA
  });
});

describe("VaultValidator", () => {
  async function setup() {
    const s = await deployStack();
    const acct = await (await ethers.getContractFactory("MockAccount")).deploy();
    const seed = wots.generateSeed();
    const dom = wots.domain(31337, s.vault.target, acct.target);
    const pk0 = wots.publicKeyHash(seed, dom, 0);
    const init = ethers.AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [s.owner.address, pk0]);
    await acct.installModule(1, s.vault.target, init);
    return { ...s, acct, seed, pk0, dom };
  }
  const ecdsa = (signer, hash) => signer.signMessage(ethers.getBytes(hash)); // EIP-191 path

  it("install records the backup in the Registry", async () => {
    const { acct, vault, registry, pk0, owner } = await setup();
    expect(await vault.isInitialized(acct.target)).to.equal(true);
    const [h, count] = await registry.commitmentOf(acct.target);
    expect(h).to.equal(pk0);
    expect(count).to.equal(1n);
    const d = await vault.accountData(acct.target);
    expect(d.owner).to.equal(owner.address);
    expect(d.flipped).to.equal(false);
  });

  it("before the flip: ECDSA owner only, both raw and EIP-191", async () => {
    const { acct, vault, owner, other, dom } = await setup();
    const opHash = ethers.id("op1");
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, await ecdsa(owner, opHash)), opHash)).to.equal(0n);
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, owner.signingKey ? "0x" : "0x"), opHash)).to.equal(1n);
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, await ecdsa(other, opHash)), opHash)).to.equal(1n);
    const w = new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32)));
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, w.signingKey.sign(opHash).serialized), opHash)).to.equal(1n);
    // a WOTS signature is not accepted before the flip
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, wots.signUserOp(wots.generateSeed(), dom, 0, opHash).signature), opHash)).to.equal(1n);
    // ERC-1271
    expect(await acct.isValidSig(vault.target, opHash, await ecdsa(owner, opHash))).to.equal("0x1626ba7e");
    expect(await acct.isValidSig(vault.target, opHash, await ecdsa(other, opHash))).to.equal("0xffffffff");
  });

  it("validateUserOp refuses calls not from the account itself", async () => {
    const { acct, vault, owner, other } = await setup();
    const opHash = ethers.id("op");
    expect(await vault.connect(other).validateUserOp.staticCall(opFor(acct.target, await ecdsa(owner, opHash)), opHash)).to.equal(1n);
  });

  it("flip permissions: owner any time, anyone after trip, keepers in batch", async () => {
    const { acct, vault, other, owner, guardian, alarm } = await setup();
    await expect(vault.connect(other).flipFor(acct.target)).to.be.revertedWithCustomError(vault, "NotAuthorized");
    await expect(vault.connect(other).flipForMany([acct.target])).to.be.revertedWithCustomError(vault, "AlarmNotTripped");
    await alarm.connect(guardian).guardianTrip();
    const acct2 = await (await ethers.getContractFactory("MockAccount")).deploy();
    await expect(vault.connect(other).flipForMany([acct.target, acct2.target, other.address])).to.emit(vault, "Flipped");
    expect(await vault.isFlipped(acct.target)).to.equal(true);
    await vault.connect(other).flipForMany([acct.target]); // already flipped: skipped, no revert
    await expect(vault.connect(owner).flipFor(acct.target)).to.be.revertedWithCustomError(vault, "AlreadyFlipped");
    // after the trip, a new install fails because the Registry is closed
    const init = ethers.AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [owner.address, ethers.id("k")]);
    await expect(acct2.installModule(1, vault.target, init)).to.be.revertedWithCustomError(await ethers.getContractAt("Registry", await vault.registry()), "AlarmTripped");
  });

  it("after the flip: WOTS only, rotates every use, replay fails, ERC-1271 off", async () => {
    const { acct, vault, owner, seed, dom } = await setup();
    await acct.exec(vault.target, vault.interface.encodeFunctionData("flip"));
    expect(await vault.isFlipped(acct.target)).to.equal(true);

    const op1 = ethers.id("op-1");
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, await ecdsa(owner, op1)), op1)).to.equal(1n);
    expect(await acct.isValidSig(vault.target, op1, await ecdsa(owner, op1))).to.equal("0xffffffff");

    const s1 = wots.signUserOp(seed, dom, 0, op1);
    expect(ethers.getBytes(s1.signature).length).to.equal(2176);
    const tx = await acct.validate(vault.target, opFor(acct.target, s1.signature), op1);
    const rc = await tx.wait();
    console.log("      flipped validateUserOp gas (tx total):", rc.gasUsed.toString());
    await expect(tx).to.emit(vault, "KeyRotated").withArgs(acct.target, 1, s1.nextPkHash);
    expect(await vault.keyIndexOf(acct.target)).to.equal(1n);
    expect((await vault.accountData(acct.target)).pqKeyHash).to.equal(s1.nextPkHash);

    // replay of the same signature fails now
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, s1.signature), op1)).to.equal(1n);
    // a signature for a different op hash fails
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, wots.signUserOp(seed, dom, 1, op1).signature), ethers.id("other"))).to.equal(1n);
    // swapping in a different next hash breaks it
    const s2 = wots.signUserOp(seed, dom, 1, ethers.id("op-2"));
    const forged = ethers.concat([ethers.id("attacker-next"), ethers.dataSlice(s2.signature, 32)]);
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, forged), ethers.id("op-2"))).to.equal(1n);
    // a signature made for the same account on another chain is rejected here
    const otherChain = wots.signUserOp(seed, { ...dom, chainId: 4663n }, 1, ethers.id("op-2"));
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, otherChain.signature), ethers.id("op-2"))).to.equal(1n);
    // the right one at index 1 works
    await acct.validate(vault.target, opFor(acct.target, s2.signature), ethers.id("op-2"));
    expect(await vault.keyIndexOf(acct.target)).to.equal(2n);
  });

  it("resetBackupKey and setOwner before the flip only", async () => {
    const { acct, vault, registry, other, dom } = await setup();
    const seed2 = wots.generateSeed();
    const pkNew = wots.publicKeyHash(seed2, dom, 0);
    await acct.exec(vault.target, vault.interface.encodeFunctionData("resetBackupKey", [pkNew]));
    expect((await registry.commitmentOf(acct.target))[1]).to.equal(2n);
    await acct.exec(vault.target, vault.interface.encodeFunctionData("setOwner", [other.address]));
    expect((await vault.accountData(acct.target)).owner).to.equal(other.address);
    await acct.exec(vault.target, vault.interface.encodeFunctionData("flip"));
    await expect(acct.exec(vault.target, vault.interface.encodeFunctionData("resetBackupKey", [pkNew]))).to.be.revertedWithCustomError(vault, "AlreadyFlipped");
    // the new seed signs
    const op = ethers.id("after-reset");
    expect(await acct.validate.staticCall(vault.target, opFor(acct.target, wots.signUserOp(seed2, dom, 0, op).signature), op)).to.equal(0n);
  });

  it("uninstall clears the account", async () => {
    const { acct, vault } = await setup();
    await acct.uninstallModule(1, vault.target, "0x");
    expect(await vault.isInitialized(acct.target)).to.equal(false);
    expect(await vault.isModuleType(1)).to.equal(true);
    expect(await vault.isModuleType(2)).to.equal(false);
  });
});
