// Local end-to-end check after deploy:local — install on a mock account, trip, sign with WOTS.
// Uses MockAccount (test-only); never run against testnet/mainnet.
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");
const wots = require("../lib/wots");

async function main() {
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 31337n) throw new Error("smoke.js is local-only");
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", "31337.json"), "utf8"));
  const [, guardian, owner] = await ethers.getSigners();
  const alarm = await ethers.getContractAt("Alarm", d.contracts.Alarm.address);
  const vault = await ethers.getContractAt("VaultValidator", d.contracts.VaultValidator.address);
  const registry = await ethers.getContractAt("Registry", d.contracts.Registry.address);
  const smokePath = path.join(__dirname, "..", "deployments", "smoke-31337.json");
  if (process.env.CHECK !== "1") {
    // phase 1: install on a fresh mock account, then trip the alarm as the guardian
    const acct = await (await ethers.getContractFactory("MockAccount")).deploy();
    const seed = wots.generateSeed();
    const init = ethers.AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [owner.address, wots.publicKeyHash(seed, wots.domain(chainId, vault.target, acct.target), 0)]);
    await (await acct.installModule(1, vault.target, init)).wait();
    console.log("installed", acct.target, "registry entries", (await registry.countOf(acct.target)).toString());
    if (!(await alarm.tripped())) await (await alarm.connect(guardian).guardianTrip()).wait();
    console.log("alarm tripped:", await alarm.tripped());
    fs.writeFileSync(smokePath, JSON.stringify({ account: acct.target, seed }, null, 2));
    console.log("next: keeper (ONCE=1 DRY_RUN=0), then CHECK=1");
    return;
  }
  // phase 2: the keeper should have flipped it; a WOTS signature must now validate and rotate
  const { account, seed } = JSON.parse(fs.readFileSync(smokePath, "utf8"));
  const acct = await ethers.getContractAt("MockAccount", account);
  console.log("flipped:", await vault.isFlipped(account));
  const opHash = ethers.id("smoke-op");
  const { signature } = wots.signUserOp(seed, wots.domain(chainId, vault.target, account), await vault.keyIndexOf(account), opHash);
  const op = { sender: account, nonce: 0, initCode: "0x", callData: "0x", accountGasLimits: ethers.ZeroHash, preVerificationGas: 0, gasFees: ethers.ZeroHash, paymasterAndData: "0x", signature };
  const res = await acct.validate.staticCall(vault.target, op, opHash);
  await (await acct.validate(vault.target, op, opHash)).wait();
  console.log("WOTS validation result:", res.toString(), "(0 = ok)  keyIndex now", (await vault.keyIndexOf(account)).toString());
}
main().catch((e) => { console.error(e); process.exit(1); });
