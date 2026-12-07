// LOCAL ONLY. Sets up a flipped ERC-7579 account on the Hardhat node so the site's rescue flow can be tried:
//   1. puts the real ERC-4337 v0.7 EntryPoint at its canonical address (hardhat_setCode),
//   2. creates an ERC-7579 reference account (MSAAdvanced) through handleOps with Quellkey as its only
//      validator, setting the backup key in the same first operation,
//   3. funds it, trips the Alarm as the guardian and flips the account.
// Writes deployments/aa-31337.json with the account and its demo seed. Never use that seed for anything real.
//   npm run deploy:local && npx hardhat run scripts/local-aa.js --network local
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const wots = require("../lib/wots");

const EP = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";

async function main() {
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 31337n) throw new Error("local-aa.js is local-only");
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", "31337.json"), "utf8"));
  const [deployer, guardian] = await ethers.getSigners();
  const vault = await ethers.getContractAt("VaultValidator", d.contracts.VaultValidator.address);
  const alarm = await ethers.getContractAt("Alarm", d.contracts.Alarm.address);

  // EntryPoint + its SenderCreator where the canonical deployment would have them
  const tmp = await (await ethers.getContractFactory("EntryPoint")).deploy();
  await network.provider.send("hardhat_setCode", [EP, await ethers.provider.getCode(tmp.target)]);
  await network.provider.send("hardhat_setCode", [ethers.getCreateAddress({ from: EP, nonce: 1 }), await ethers.provider.getCode(ethers.getCreateAddress({ from: tmp.target, nonce: 1 }))]);
  const ep = await ethers.getContractAt("EntryPoint", EP);

  const impl = await (await ethers.getContractFactory("MSAAdvanced")).deploy();
  const factory = await (await ethers.getContractFactory("MSAFactory")).deploy(impl.target);
  const bootstrap = await (await ethers.getContractFactory("Bootstrap")).deploy();

  const owner = ethers.Wallet.createRandom();
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const init = await bootstrap._getInitMSACalldata([{ module: vault.target, data: coder.encode(["address", "bytes32"], [owner.address, ethers.ZeroHash]) }], [], { module: ethers.ZeroAddress, data: "0x" }, []);
  const salt = ethers.id("quellkey-local-" + Date.now());
  const account = await factory.getFunction("getAddress(bytes32,bytes)")(salt, init);
  const initCode = ethers.concat([factory.target, factory.interface.encodeFunctionData("createAccount", [salt, init])]);

  const seed = wots.generateSeed();
  const pk0 = wots.publicKeyHash(seed, wots.domain(chainId, vault.target, account), 0);
  await (await deployer.sendTransaction({ to: account, value: ethers.parseEther("2") })).wait();

  const MSA = new ethers.Interface(["function execute(bytes32 mode, bytes executionCalldata)"]);
  const callData = MSA.encodeFunctionData("execute", [ethers.ZeroHash, ethers.solidityPacked(["address", "uint256", "bytes"], [vault.target, 0, vault.interface.encodeFunctionData("resetBackupKey", [pk0])])]);
  const pack = (hi, lo) => ethers.solidityPacked(["uint128", "uint128"], [hi, lo]);
  const op = { sender: account, nonce: await ep.getNonce(account, BigInt(vault.target) << 32n), initCode, callData, accountGasLimits: pack(600000n, 300000n), preVerificationGas: 60000n, gasFees: pack(1n, 3_000_000_000n), paymasterAndData: "0x", signature: "0x" };
  op.signature = await owner.signMessage(ethers.getBytes(await ep.getUserOpHash(op)));
  await (await ep.handleOps([op], deployer.address)).wait();
  console.log("account", account, "backup key", (await vault.accountData(account)).pqKeyHash === pk0 ? "set" : "MISSING");

  if (!(await alarm.tripped())) await (await alarm.connect(guardian).guardianTrip()).wait();
  await (await vault.flipForMany([account])).wait();
  console.log("flipped:", await vault.isFlipped(account), "balance", ethers.formatEther(await ethers.provider.getBalance(account)), "ETH");

  fs.writeFileSync(path.join(__dirname, "..", "deployments", "aa-31337.json"), JSON.stringify({ account, seed, note: "LOCAL DEMO ONLY" }, null, 2));
  console.log("wrote deployments/aa-31337.json");
}
main().catch((e) => { console.error(e); process.exit(1); });
