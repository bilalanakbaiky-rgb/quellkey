// Verify the three contracts on Blockscout from deployments/<chainId>.json.
//   npx hardhat run scripts/verify.js --network testnet|mainnet
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const { chainId } = await hre.ethers.provider.getNetwork();
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", `${chainId}.json`), "utf8"));
  const a = d.alarm;
  const jobs = [
    ["Alarm", d.contracts.Alarm.address, [a.seed, a.thresholdTier, a.revealDelay, a.guardian, a.points.map((p) => p.qx), a.points.map((p) => p.qy), a.points.map((p) => p.counter)]],
    ["Registry", d.contracts.Registry.address, d.contracts.Registry.args],
    ["VaultValidator", d.contracts.VaultValidator.address, d.contracts.VaultValidator.args],
  ];
  for (const [name, address, constructorArguments] of jobs) {
    try {
      await hre.run("verify:verify", { address, constructorArguments, contract: `contracts/${name}.sol:${name}` });
      console.log("verified", name);
    } catch (e) {
      console.log(name, "→", e.message.split("\n")[0]);
    }
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
