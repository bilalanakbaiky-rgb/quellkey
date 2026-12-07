// TESTNET ONLY. Full Quellkey lifecycle on Robinhood Chain testnet against the REAL ERC-4337 v0.7 EntryPoint,
// with an ERC-7579 reference account (MSAAdvanced) and no bundler (handleOps is sent from the deployer):
//   1. deploys a SEPARATE Alarm/Registry/Vault set (so the public testnet alarm stays armed),
//   2. creates the account through handleOps with Quellkey as its only validator and sets the backup key,
//   3. runs an ordinary ECDSA op, trips this set's alarm (deployer = guardian) and flips the account,
//   4. checks that ECDSA is now refused, then sends two WOTS-signed ops (index 0 and 1) moving ETH out,
//   5. checks that an old-index signature is refused.
// Writes deployments/e2e-46630.json. The seed there controls testnet dust only.
//   npx hardhat run scripts/testnet-e2e.js --network testnet
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");
const wots = require("../lib/wots");
const { derive } = require("./alarm-points");

const EP = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const VGL = 400000n, CGL = 150000n, PVG = 80000n;
const pack = (hi, lo) => ethers.solidityPacked(["uint128", "uint128"], [hi, lo]);
const MSA = new ethers.Interface(["function execute(bytes32 mode, bytes executionCalldata)"]);
const execCall = (to, data = "0x", value = 0n) => MSA.encodeFunctionData("execute", [ethers.ZeroHash, ethers.solidityPacked(["address", "uint256", "bytes"], [to, value, data])]);
const step = (s) => console.log("\n==", s);

async function main() {
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 46630n) throw new Error("testnet-e2e.js runs on Robinhood Chain testnet (46630) only");
  const [me] = await ethers.getSigners();
  const startBal = await ethers.provider.getBalance(me.address);
  console.log("deployer", me.address, ethers.formatEther(startBal), "ETH");
  if ((await ethers.provider.getCode(EP)).length < 1000) throw new Error("EntryPoint v0.7 not found");
  const ep = await ethers.getContractAt("EntryPoint", EP);
  const fee = (await ethers.provider.getFeeData()).gasPrice;
  const gasFees = pack(fee / 10n || 1n, fee * 3n);

  step("1. separate Quellkey set for this test");
  const seedA = ethers.hexlify(ethers.randomBytes(32));
  const pts = derive(seedA);
  const alarm = await (await ethers.getContractFactory("Alarm")).deploy(seedA, 1, 20, me.address, pts.map((p) => p.qx), pts.map((p) => p.qy), pts.map((p) => p.counter));
  await alarm.waitForDeployment();
  const registry = await (await ethers.getContractFactory("Registry")).deploy(alarm.target);
  await registry.waitForDeployment();
  const vault = await (await ethers.getContractFactory("VaultValidator")).deploy(alarm.target, registry.target);
  await vault.waitForDeployment();
  console.log("Alarm", alarm.target, "Registry", registry.target, "Vault", vault.target);

  step("2. ERC-7579 reference account (MSAAdvanced) + factory + bootstrap");
  const impl = await (await ethers.getContractFactory("MSAAdvanced")).deploy(); await impl.waitForDeployment();
  const factory = await (await ethers.getContractFactory("MSAFactory")).deploy(impl.target); await factory.waitForDeployment();
  const bootstrap = await (await ethers.getContractFactory("Bootstrap")).deploy(); await bootstrap.waitForDeployment();
  console.log("impl", impl.target, "factory", factory.target, "bootstrap", bootstrap.target);

  const owner = ethers.Wallet.createRandom();
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const init = await bootstrap._getInitMSACalldata([{ module: vault.target, data: coder.encode(["address", "bytes32"], [owner.address, ethers.ZeroHash]) }], [], { module: ethers.ZeroAddress, data: "0x" }, []);
  const salt = ethers.id("quellkey-testnet-e2e-" + Date.now());
  const account = await factory.getFunction("getAddress(bytes32,bytes)")(salt, init);
  const initCode = ethers.concat([factory.target, factory.interface.encodeFunctionData("createAccount", [salt, init])]);
  const dom = wots.domain(chainId, vault.target, account);
  const seed = wots.generateSeed();
  const pk0 = wots.publicKeyHash(seed, dom, 0);
  const save = (extra = {}) => fs.writeFileSync(path.join(__dirname, "..", "deployments", "e2e-46630.json"), JSON.stringify({
    note: "TESTNET E2E ONLY. Separate contract set; the seed controls testnet dust.", chainId: 46630,
    contracts: { alarm: alarm.target, registry: registry.target, vault: vault.target, msaImpl: impl.target, factory: factory.target, bootstrap: bootstrap.target },
    account, owner: owner.address, ownerKey: owner.privateKey, seed, ...extra,
  }, null, 2));
  save();
  await (await me.sendTransaction({ to: account, value: ethers.parseEther("0.002") })).wait();
  console.log("account", account, "(counterfactual, prefunded 0.002 ETH)");

  const nonceKey = BigInt(vault.target) << 32n;
  const build = async (callData, ic = "0x") => ({ sender: account, nonce: await ep.getNonce(account, nonceKey), initCode: ic, callData, accountGasLimits: pack(VGL, CGL), preVerificationGas: PVG, gasFees, paymasterAndData: "0x", signature: "0x" });
  const send = async (op, label) => {
    const tx = await ep.handleOps([op], me.address);
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => { try { return ep.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "UserOperationEvent");
    if (!ev || !ev.args.success) throw new Error(`${label}: op failed (tx ${tx.hash})`);
    console.log(`${label}: ok · actualGasUsed ${ev.args.actualGasUsed} · tx ${tx.hash}`);
    return tx.hash;
  };
  const refused = async (op, label) => {
    try { await ep.handleOps.staticCall([op], me.address); throw new Error(`${label}: was NOT refused`); }
    catch (e) {
      if (String(e.message).includes("was NOT refused")) throw e;
      const d = e.data && (() => { try { return ep.interface.parseError(e.data); } catch { return null; } })();
      console.log(`${label}: refused as expected · ${d ? `${d.name}(${d.args.map(String).join(", ")})` : e.shortMessage || e.message}`);
    }
  };
  const txs = {};

  step("3. first op: deploy the account and set the backup key (ECDSA)");
  let op = await build(execCall(vault.target, vault.interface.encodeFunctionData("resetBackupKey", [pk0])), initCode);
  op.signature = await owner.signMessage(ethers.getBytes(await ep.getUserOpHash(op)));
  txs.deploy = await send(op, "deploy + resetBackupKey");
  const ad = await vault.accountData(account);
  if (ad.pqKeyHash !== pk0) throw new Error("backup key not set");
  console.log("registry first == pk0:", (await registry.recordOf(account)).first === pk0);

  step("4. ordinary ECDSA op before the flip (send 0.0001 ETH back)");
  op = await build(execCall(me.address, "0x", ethers.parseEther("0.0001")));
  op.signature = await owner.signMessage(ethers.getBytes(await ep.getUserOpHash(op)));
  txs.ecdsa = await send(op, "ECDSA transfer");

  step("5. trip this set's alarm and flip the account");
  await (await alarm.guardianTrip()).wait();
  const ft = await vault.flipForMany([account]); await ft.wait(); txs.flip = ft.hash;
  console.log("tripped", await alarm.tripped(), "· flipped", await vault.isFlipped(account), "· tx", ft.hash);

  step("6. ECDSA after the flip");
  op = await build(execCall(me.address, "0x", ethers.parseEther("0.0001")));
  op.signature = await owner.signMessage(ethers.getBytes(await ep.getUserOpHash(op)));
  await refused(op, "ECDSA after flip");

  step("7. WOTS rescue ops (index 0, then 1)");
  op.signature = wots.signUserOp(seed, dom, 0, await ep.getUserOpHash(op)).signature;
  txs.wots0 = await send(op, "WOTS index 0 (0.0001 ETH out)");
  op = await build(execCall(me.address, "0x", ethers.parseEther("0.0005")));
  op.signature = wots.signUserOp(seed, dom, 1, await ep.getUserOpHash(op)).signature;
  txs.wots1 = await send(op, "WOTS index 1 (0.0005 ETH out)");
  console.log("keyIndex now", (await vault.keyIndexOf(account)).toString());

  step("8. old index on a new op");
  op = await build(execCall(me.address, "0x", ethers.parseEther("0.0001")));
  op.signature = wots.signUserOp(seed, dom, 1, await ep.getUserOpHash(op)).signature;
  await refused(op, "reused index 1");

  save({ txs, keyIndex: Number(await vault.keyIndexOf(account)) });
  const endBal = await ethers.provider.getBalance(me.address);
  console.log(`\nALL PASSED · account ${ethers.formatEther(await ethers.provider.getBalance(account))} ETH left · deployer spent ${ethers.formatEther(startBal - endBal)} ETH`);
}
main().catch((e) => { console.error(e); process.exit(1); });
