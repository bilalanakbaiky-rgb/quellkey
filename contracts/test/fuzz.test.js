// Randomised and edge-case checks. Set FUZZ_RUNS to go deeper (default keeps `npm test` quick).
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { mine } = require("@nomicfoundation/hardhat-network-helpers");
const wots = require("../lib/wots");
const { CURVES, mul } = require("../scripts/curves");
const { derive } = require("../scripts/alarm-points");

const RUNS = Number(process.env.FUZZ_RUNS || 25);
const rnd32 = () => ethers.hexlify(ethers.randomBytes(32));
const randDom = () => wots.domain(BigInt(ethers.hexlify(ethers.randomBytes(4))), ethers.Wallet.createRandom().address, ethers.Wallet.createRandom().address);
const op = (sender, signature) => ({ sender, nonce: 0, initCode: "0x", callData: "0x", accountGasLimits: ethers.ZeroHash, preVerificationGas: 0, gasFees: ethers.ZeroHash, paymasterAndData: "0x", signature });

describe("Fuzz: WOTS+", function () {
  this.timeout(600_000);
  let h;
  before(async () => { h = await (await ethers.getContractFactory("WOTSHarness")).deploy(); });

  it(`digits agree with Solidity on ${RUNS * 4} random and edge messages`, async () => {
    const msgs = [ethers.ZeroHash, "0x" + "ff".repeat(32), "0x" + "0f".repeat(32), "0x" + "f0".repeat(32)];
    for (let i = 0; i < RUNS * 4; i++) msgs.push(rnd32());
    for (const m of msgs) expect((await h.digits(m)).map(Number)).to.deep.equal(wots.digits(m));
  });

  it(`no message dominates another (the checksum blocks forward-hashing), ${RUNS * 40} pairs`, () => {
    // A forger holding a signature of m can only produce digits ≥ those of m. Forgery needs m' ≠ m with
    // every digit of m' ≥ the digit of m; the checksum makes that impossible.
    for (let i = 0; i < RUNS * 40; i++) {
      const a = wots.digits(rnd32());
      // worst case for the forger: raise one message digit by one
      const bBytes = ethers.getBytes(rnd32());
      const b = wots.digits(bBytes);
      const dominates = b.every((v, k) => v >= a[k]) && b.some((v, k) => v !== a[k]);
      expect(dominates).to.equal(false);
    }
    // targeted: take m, bump each message digit by one in turn; the checksum must drop somewhere
    for (let i = 0; i < RUNS; i++) {
      const m = ethers.getBytes(rnd32());
      const a = wots.digits(m);
      for (let pos = 0; pos < 64; pos++) {
        if (a[pos] === 15) continue;
        const m2 = Uint8Array.from(m);
        const byte = pos >> 1;
        m2[byte] = pos % 2 === 0 ? m2[byte] + 16 : m2[byte] + 1;
        const b = wots.digits(m2);
        expect(b.slice(64).some((v, k) => v < a[64 + k])).to.equal(true);
      }
    }
  });

  it(`sign/recover agree with Solidity on ${RUNS} random domains`, async () => {
    for (let i = 0; i < RUNS; i++) {
      const dom = randDom(), seed = wots.generateSeed(), m = rnd32(), n = i % 5;
      const sig = wots.sign(seed, dom, n, m);
      expect(await h.recover(wots.tweak(dom, n), m, sig)).to.equal(wots.publicKeyHash(seed, dom, n));
    }
  });

  it("random bit flips anywhere in a signature break it", async () => {
    const dom = randDom(), seed = wots.generateSeed(), m = rnd32();
    const sig = ethers.getBytes(wots.sign(seed, dom, 0, m));
    const pk = wots.publicKeyHash(seed, dom, 0);
    for (let i = 0; i < RUNS * 2; i++) {
      const bad = Uint8Array.from(sig);
      const pos = Math.floor(Math.random() * bad.length);
      bad[pos] ^= 1 << Math.floor(Math.random() * 8);
      expect(await h.recover(wots.tweak(dom, 0), m, bad)).to.not.equal(pk);
    }
  });

  it("worst-case verification gas stays well under a 400k verificationGasLimit", async () => {
    // all-zero digits = the most hashing the verifier can be made to do on the message chains
    const dom = randDom(), seed = wots.generateSeed();
    let worst = 0n;
    for (const m of [ethers.ZeroHash, "0x" + "01".repeat(32), rnd32()]) {
      const sig = wots.sign(seed, dom, 0, m);
      const [ok, used] = await h.verifyGas(wots.tweak(dom, 0), m, sig, wots.publicKeyHash(seed, dom, 0));
      expect(ok).to.equal(true);
      if (used > worst) worst = used;
    }
    console.log("      worst WOTS verify gas:", worst.toString());
    expect(worst).to.be.lt(200_000n);
  });
});

describe("Fuzz: VaultValidator input handling", function () {
  this.timeout(600_000);

  async function flippedAccount() {
    const [, guardian, owner] = await ethers.getSigners();
    const SEED = "0x" + "33".repeat(32);
    const pts = derive(SEED);
    const alarm = await (await ethers.getContractFactory("Alarm")).deploy(SEED, 1, 20, guardian.address, pts.map((p) => p.qx), pts.map((p) => p.qy), pts.map((p) => p.counter));
    const registry = await (await ethers.getContractFactory("Registry")).deploy(alarm.target);
    const vault = await (await ethers.getContractFactory("VaultValidator")).deploy(alarm.target, registry.target);
    const acct = await (await ethers.getContractFactory("MockAccount")).deploy();
    const seed = wots.generateSeed();
    const dom = wots.domain(31337, vault.target, acct.target);
    await acct.installModule(1, vault.target, ethers.AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [owner.address, wots.publicKeyHash(seed, dom, 0)]));
    await acct.exec(vault.target, vault.interface.encodeFunctionData("flip"));
    return { acct, vault, seed, dom };
  }

  it("wrong-length and malformed signatures fail without reverting", async () => {
    const { acct, vault, seed, dom } = await flippedAccount();
    const hsh = rnd32();
    const good = ethers.getBytes(wots.signUserOp(seed, dom, 0, hsh).signature);
    const cases = [
      new Uint8Array(0), new Uint8Array(65), good.slice(0, 2175), ethers.concat([good, "0x00"]), ethers.concat([good, good]),
      ethers.concat([ethers.ZeroHash, good.slice(32)]), // zero next key
      new Uint8Array(2176), // all zeros
      ethers.randomBytes(2176),
    ];
    for (const c of cases) expect(await acct.validate.staticCall(vault.target, op(acct.target, c), hsh)).to.equal(1n);
    expect(await acct.validate.staticCall(vault.target, op(acct.target, good), hsh)).to.equal(0n);
    expect(await vault.keyIndexOf(acct.target)).to.equal(0n); // static calls changed nothing
  });

  it(`random op hashes: only the matching signature validates (${RUNS} runs)`, async () => {
    const { acct, vault, seed, dom } = await flippedAccount();
    for (let i = 0; i < RUNS; i++) {
      const hsh = rnd32(), other = rnd32();
      const sig = wots.signUserOp(seed, dom, 0, hsh).signature;
      expect(await acct.validate.staticCall(vault.target, op(acct.target, sig), other)).to.equal(1n);
      expect(await acct.validate.staticCall(vault.target, op(acct.target, sig), hsh)).to.equal(0n);
    }
  });

  it("an ECDSA signature with high s (malleated) is refused before the flip", async () => {
    const [, guardian, owner] = await ethers.getSigners();
    const SEED = "0x" + "44".repeat(32);
    const pts = derive(SEED);
    const alarm = await (await ethers.getContractFactory("Alarm")).deploy(SEED, 1, 20, guardian.address, pts.map((p) => p.qx), pts.map((p) => p.qy), pts.map((p) => p.counter));
    const registry = await (await ethers.getContractFactory("Registry")).deploy(alarm.target);
    const vault = await (await ethers.getContractFactory("VaultValidator")).deploy(alarm.target, registry.target);
    const acct = await (await ethers.getContractFactory("MockAccount")).deploy();
    await acct.installModule(1, vault.target, ethers.AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [owner.address, ethers.id("k")]));
    const hsh = rnd32();
    const sig = ethers.Signature.from(await owner.signMessage(ethers.getBytes(hsh)));
    const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const highS = ethers.concat([sig.r, ethers.toBeHex(N - BigInt(sig.s), 32), ethers.toBeHex(sig.v === 27 ? 28 : 27, 1)]);
    expect(await acct.validate.staticCall(vault.target, op(acct.target, sig.serialized), hsh)).to.equal(0n);
    expect(await acct.validate.staticCall(vault.target, op(acct.target, highS), hsh)).to.equal(1n);
  });
});

describe("Fuzz: curves and Alarm", function () {
  this.timeout(600_000);

  it(`k·G matches the JS reference for ${RUNS} random k per curve`, async () => {
    const h = await (await ethers.getContractFactory("CurveHarness")).deploy();
    for (const c of CURVES) {
      for (let i = 0; i < RUNS; i++) {
        const k = (BigInt(ethers.hexlify(ethers.randomBytes(32))) % (c.n - 1n)) + 1n;
        const [x, y, inf] = await h.mulG(c.p, c.a, c.b, c.gx, c.gy, c.n, k);
        const P = mul(c, k);
        expect([x, y, inf]).to.deep.equal([P[0], P[1], false]);
      }
    }
  });

  it(`random wrong answers never break a tier (${RUNS} runs)`, async () => {
    const [, guardian, solver] = await ethers.getSigners();
    const ks = [777n, 888n, 999n];
    const P = CURVES.map((c, i) => mul(c, ks[i]));
    const alarm = await (await ethers.getContractFactory("AlarmTestable")).deploy(ethers.ZeroHash, 1, 1, guardian.address, P.map((p) => p[0]), P.map((p) => p[1]), [0, 0, 0]);
    const salt = ethers.ZeroHash;
    for (let i = 0; i < RUNS; i++) {
      const tier = i % 3;
      let k = (BigInt(ethers.hexlify(ethers.randomBytes(20))) % (CURVES[tier].n - 1n)) + 1n;
      if (k === ks[tier]) k += 1n;
      await alarm.connect(solver).commitClaim(await alarm.claimHash(k, solver.address, salt));
      await mine(1);
      await expect(alarm.connect(solver).revealClaim(tier, k, salt)).to.be.revertedWithCustomError(alarm, "WrongKey");
    }
    expect(await alarm.tripped()).to.equal(false);
  });

  it("a payout that the claimer refuses leaves the tier unbroken", async () => {
    const [, guardian] = await ethers.getSigners();
    const ks = [777n, 888n, 999n];
    const P = CURVES.map((c, i) => mul(c, ks[i]));
    const alarm = await (await ethers.getContractFactory("AlarmTestable")).deploy(ethers.ZeroHash, 1, 1, guardian.address, P.map((p) => p[0]), P.map((p) => p[1]), [0, 0, 0]);
    await alarm.fund(1, { value: 5n });
    const rej = await (await ethers.getContractFactory("RejectEther")).deploy();
    const salt = ethers.ZeroHash;
    const hsh = await alarm.claimHash(ks[1], rej.target, salt);
    await rej.getFunction("call")(alarm.target, alarm.interface.encodeFunctionData("commitClaim", [hsh]));
    await mine(1);
    await expect(rej.getFunction("call")(alarm.target, alarm.interface.encodeFunctionData("revealClaim", [1, ks[1], salt]))).to.be.reverted;
    expect((await alarm.getTier(1)).broken).to.equal(false);
    expect(await alarm.tripped()).to.equal(false);
  });
});
