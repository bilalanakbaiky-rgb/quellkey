// Local end-to-end check for keeper/keeper.js. Against `npx hardhat node --port 8565`:
//   STEP=setup npx hardhat run scripts/keeper-e2e.js --network local   -> deploys, installs the vault on 5 accounts
//   (run the keeper)  ->  STEP=trip ... -> trips via the test guardian  ->  (run the keeper)  ->  STEP=check ...
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");
const wots = require("../lib/wots");
const { derive } = require("./alarm-points");
const F = path.join(__dirname, "..", "deployments", "keeper-e2e-31337.json");

async function main() {
  const step = process.env.STEP;
  const [, guardian, owner] = await ethers.getSigners();
  if (step === "setup") {
    const SEED = ethers.id("keeper-e2e");
    const pts = derive(SEED);
    const alarm = await (await ethers.getContractFactory("Alarm")).deploy(SEED, 1, 20, guardian.address, pts.map((p) => p.qx), pts.map((p) => p.qy), pts.map((p) => p.counter));
    const registry = await (await ethers.getContractFactory("Registry")).deploy(alarm.target);
    const vault = await (await ethers.getContractFactory("VaultValidator")).deploy(alarm.target, registry.target);
    const start = await ethers.provider.getBlockNumber();
    const accounts = [];
    for (let i = 0; i < 5; i++) {
      const acct = await (await ethers.getContractFactory("MockAccount")).deploy();
      const dom = wots.domain(31337, vault.target, acct.target);
      // account 4 installs with an empty key: the keeper must skip it
      const pk = i === 4 ? ethers.ZeroHash : wots.publicKeyHash(wots.generateSeed(), dom, 0);
      await (await acct.installModule(1, vault.target, ethers.AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [owner.address, pk]))).wait();
      accounts.push(acct.target);
    }
    // account 3 flips itself before the trip
    const a3 = await ethers.getContractAt("MockAccount", accounts[3]);
    await (await a3.exec(vault.target, vault.interface.encodeFunctionData("flip"))).wait();
    fs.writeFileSync(F, JSON.stringify({ alarm: alarm.target, vault: vault.target, start, accounts }, null, 2));
    console.log(`ALARM_ADDRESS=${alarm.target} VAULT_ADDRESS=${vault.target} START_BLOCK=${start}`);
  } else if (step === "trip") {
    const d = JSON.parse(fs.readFileSync(F, "utf8"));
    await (await (await ethers.getContractAt("Alarm", d.alarm)).connect(guardian).guardianTrip()).wait();
    console.log("tripped");
  } else if (step === "check") {
    const d = JSON.parse(fs.readFileSync(F, "utf8"));
    const vault = await ethers.getContractAt("VaultValidator", d.vault);
    const res = [];
    for (const a of d.accounts) res.push((await vault.accountData(a)).flipped);
    console.log("flipped:", JSON.stringify(res), "expected: [true,true,true,true,false]");
    if (JSON.stringify(res) !== "[true,true,true,true,false]") process.exit(1);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
