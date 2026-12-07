// Guardian Safe (Safe v1.4.1, the official deployments that exist on Robinhood Chain 4663 and 46630).
//
//   MODE=create  OWNERS=0xA,0xB,0xC,0xD,0xE  THRESHOLD=3   npx hardhat run scripts/guardian-safe.js --network mainnet
//       Deploys a SafeL2 proxy with those owners. Put the printed address in GUARDIAN before deploying Quellkey.
//   MODE=status  SAFE=0x…                                  owners, threshold, nonce
//   MODE=hash    SAFE=0x…  [ALARM=0x…]                     the Safe transaction hash for Alarm.guardianTrip()
//   MODE=approve SAFE=0x…  [ALARM=0x…]                     the signer of this run (an owner) approves that hash
//   MODE=exec    SAFE=0x…  [ALARM=0x…]                     executes once THRESHOLD owners approved (anyone can send it)
//
// Owners who use MetaMask do not need this script to approve: open the Safe on the block explorer
// (Contract → Write proxy), connect, and call approveHash(<hash from MODE=hash>). ALARM defaults to the
// address in deployments/<chainId>.json.
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");

const FACTORY = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67"; // SafeProxyFactory 1.4.1
const SINGLETON_L2 = "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762"; // SafeL2 1.4.1
const FALLBACK = "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99"; // CompatibilityFallbackHandler 1.4.1
const SAFE_ABI = [
  "function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function nonce() view returns (uint256)",
  "function VERSION() view returns (string)",
  "function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)",
  "function approveHash(bytes32 hashToApprove)",
  "function approvedHashes(address owner, bytes32 hash) view returns (uint256)",
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
];
const FACTORY_ABI = ["function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)", "event ProxyCreation(address indexed proxy, address singleton)"];
const ALARM_ABI = ["function guardianTrip()", "function guardian() view returns (address)", "function tripped() view returns (bool)"];

async function main() {
  const env = process.env, mode = env.MODE || "status";
  const [me] = await ethers.getSigners();
  const { chainId } = await ethers.provider.getNetwork();
  console.log(`chain ${chainId} · signer ${me.address} · mode ${mode}`);
  for (const a of [FACTORY, SINGLETON_L2, FALLBACK]) if ((await ethers.provider.getCode(a)) === "0x") throw new Error(`Safe 1.4.1 contract ${a} is not on this chain`);

  if (mode === "create") {
    const owners = (env.OWNERS || "").split(",").map((s) => s.trim()).filter(Boolean).map((a) => ethers.getAddress(a));
    const threshold = Number(env.THRESHOLD || 3);
    if (owners.length < threshold || threshold < 1) throw new Error("OWNERS must list at least THRESHOLD addresses");
    if (new Set(owners.map((o) => o.toLowerCase())).size !== owners.length) throw new Error("duplicate owner");
    if (chainId === 4663n && (owners.length < 5 || threshold < 3)) throw new Error("On mainnet use at least 5 owners and threshold 3");
    const init = new ethers.Interface(SAFE_ABI).encodeFunctionData("setup", [owners, threshold, ethers.ZeroAddress, "0x", FALLBACK, ethers.ZeroAddress, 0, ethers.ZeroAddress]);
    const factory = new ethers.Contract(FACTORY, FACTORY_ABI, me);
    const salt = BigInt(env.SALT_NONCE || Date.now());
    const tx = await factory.createProxyWithNonce(SINGLETON_L2, init, salt);
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => { try { return factory.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "ProxyCreation");
    const safe = new ethers.Contract(ev.args.proxy, SAFE_ABI, me);
    console.log(`Safe ${safe.target} · version ${await safe.VERSION()} · threshold ${await safe.getThreshold()} of ${(await safe.getOwners()).length} · tx ${tx.hash}`);
    const out = path.join(__dirname, "..", "deployments", `guardian-safe-${chainId}.json`);
    fs.writeFileSync(out, JSON.stringify({ safe: safe.target, owners, threshold, tx: tx.hash, createdAt: new Date().toISOString() }, null, 2));
    console.log(`wrote ${out}\nNext: put GUARDIAN=${safe.target} in .env`);
    return;
  }

  if (!env.SAFE) throw new Error("Set SAFE=0x…");
  const safe = new ethers.Contract(ethers.getAddress(env.SAFE), SAFE_ABI, me);
  const owners = await safe.getOwners(), threshold = await safe.getThreshold(), nonce = await safe.nonce();
  console.log(`Safe ${safe.target} · ${threshold} of ${owners.length} · nonce ${nonce}\nowners ${owners.join(", ")}`);
  if (mode === "status") return;

  let alarmAddr = env.ALARM;
  if (!alarmAddr) alarmAddr = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", `${chainId}.json`), "utf8")).contracts.Alarm.address;
  const alarm = new ethers.Contract(alarmAddr, ALARM_ABI, me);
  if ((await alarm.guardian()).toLowerCase() !== safe.target.toLowerCase()) throw new Error(`Alarm ${alarmAddr} has guardian ${await alarm.guardian()}, not this Safe`);
  if (await alarm.tripped()) { console.log("The alarm has already tripped."); return; }
  const data = alarm.interface.encodeFunctionData("guardianTrip");
  const args = [alarm.target, 0, data, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress];
  const hash = await safe.getTransactionHash(...args, nonce);
  const approved = [];
  for (const o of owners) if ((await safe.approvedHashes(o, hash)) !== 0n) approved.push(o);
  console.log(`guardianTrip() on Alarm ${alarm.target}\nsafeTxHash ${hash}\napproved by ${approved.length}/${threshold}: ${approved.join(", ") || "nobody yet"}`);

  if (mode === "hash") return;
  if (mode === "approve") {
    if (!owners.map((o) => o.toLowerCase()).includes(me.address.toLowerCase())) throw new Error("The signer is not an owner of this Safe");
    const tx = await safe.approveHash(hash); await tx.wait();
    console.log(`approved · tx ${tx.hash}`);
    return;
  }
  if (mode === "exec") {
    // pre-validated signatures (v = 1): approved hashes, plus the sender itself if it is an owner
    const signers = new Set(approved.map((o) => o.toLowerCase()));
    if (owners.map((o) => o.toLowerCase()).includes(me.address.toLowerCase())) signers.add(me.address.toLowerCase());
    if (BigInt(signers.size) < threshold) throw new Error(`Only ${signers.size} of ${threshold} approvals`);
    const sigs = ethers.concat([...signers].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).slice(0, Number(threshold)).map((o) => ethers.concat([ethers.zeroPadValue(o, 32), ethers.ZeroHash, "0x01"])));
    const tx = await safe.execTransaction(...args, sigs); await tx.wait();
    console.log(`executed · tx ${tx.hash} · alarm tripped: ${await alarm.tripped()}`);
    return;
  }
  throw new Error(`unknown MODE ${mode}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
