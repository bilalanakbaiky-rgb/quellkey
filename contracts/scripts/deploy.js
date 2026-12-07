// Deploy Alarm → Registry → VaultValidator and write deployments/<chainId>.json.
//
// Environment (.env):
//   GUARDIAN        address allowed to trip the alarm once. On mainnet a contract (a Safe, 3-of-5), or "none":
//                   the burn address 0x…dEaD, so only a solved bounty can trip the alarm.
//   ALARM_SEED      32-byte hex seed for the challenge points. Required on testnet/mainnet. Publish how it was made.
//   THRESHOLD_TIER  0, 1 or 2 (default 1 = secp192r1 trips the alarm)
//   REVEAL_DELAY    blocks between commit and reveal (default 20 ≈ 4 min of L1 blocks)
//   FUND_TIER0/1/2  optional ETH to put on each bounty right after deploy (e.g. 0.05)
//   CONFIRM_MAINNET must be "yes" to deploy on chain 4663
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const { derive, EXAMPLE_SEED } = require("./alarm-points");
const NO_GUARDIAN = "0x000000000000000000000000000000000000dEaD"; // nobody holds this key

async function main() {
  const [deployer, localGuardian] = await ethers.getSigners();
  const { chainId } = await ethers.provider.getNetwork();
  const isMainnet = chainId === 4663n;
  const isLocal = chainId === 31337n;
  const env = process.env;

  if (isMainnet && env.CONFIRM_MAINNET !== "yes") throw new Error("Set CONFIRM_MAINNET=yes to deploy on mainnet.");

  // GUARDIAN=none → no guardian: the Alarm gets the burn address, so only a solved bounty can trip it.
  let guardian = env.GUARDIAN;
  const noGuardian = (guardian || "").trim().toLowerCase() === "none";
  if (noGuardian) guardian = NO_GUARDIAN;
  if (!guardian) {
    if (!isLocal) throw new Error('GUARDIAN is required: a Safe address, or "none" for no guardian.');
    guardian = localGuardian.address;
  }
  guardian = ethers.getAddress(guardian);
  const guardianCode = await ethers.provider.getCode(guardian);
  if (noGuardian) console.log("no guardian: the Alarm trips only when a bounty is solved");
  else if (isMainnet && guardianCode === "0x") throw new Error('On mainnet GUARDIAN must be a contract (Safe multisig), or "none".');
  else if (!isLocal && guardianCode === "0x") console.warn("! GUARDIAN is an EOA. Fine for testnet only.");

  let seed = env.ALARM_SEED;
  if (!seed) {
    if (!isLocal) throw new Error("ALARM_SEED is required (32-byte hex).");
    seed = ethers.hexlify(ethers.randomBytes(32));
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(seed)) throw new Error("ALARM_SEED must be 0x + 64 hex chars.");
  if (isMainnet && seed.toLowerCase() === EXAMPLE_SEED) throw new Error("Refusing the example seed on mainnet.");

  const threshold = Number(env.THRESHOLD_TIER ?? 1);
  const delay = Number(env.REVEAL_DELAY ?? 20);
  if (isMainnet && delay < 10) throw new Error("REVEAL_DELAY below 10 blocks is too short for mainnet.");
  const pts = derive(seed);

  const bal = await ethers.provider.getBalance(deployer.address);
  console.log(`network ${network.name} (${chainId})  deployer ${deployer.address}  balance ${ethers.formatEther(bal)} ETH`);
  console.log(`guardian ${guardian}${guardianCode === "0x" ? " (EOA)" : " (contract)"}  threshold ${threshold}  revealDelay ${delay}`);
  console.log(`seed ${seed}  counters ${pts.map((p) => p.counter).join(",")}`);

  const Alarm = await ethers.getContractFactory("Alarm");
  const alarmArgs = [seed, threshold, delay, guardian, pts.map((p) => p.qx), pts.map((p) => p.qy), pts.map((p) => p.counter)];
  const alarm = await Alarm.deploy(...alarmArgs);
  const alarmRc = await alarm.deploymentTransaction().wait();
  console.log("Alarm          ", alarm.target);

  const registry = await (await ethers.getContractFactory("Registry")).deploy(alarm.target);
  await registry.deploymentTransaction().wait();
  console.log("Registry       ", registry.target);

  const vault = await (await ethers.getContractFactory("VaultValidator")).deploy(alarm.target, registry.target);
  const vaultRc = await vault.deploymentTransaction().wait();
  console.log("VaultValidator ", vault.target);

  const funded = [];
  for (const t of [0, 1, 2]) {
    const v = env[`FUND_TIER${t}`];
    if (v && Number(v) > 0) {
      await (await alarm.fund(t, { value: ethers.parseEther(v) })).wait();
      funded.push({ tier: t, eth: v });
      console.log(`funded tier ${t}: ${v} ETH`);
    }
  }

  const out = {
    chainId: Number(chainId),
    network: network.name,
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    startBlock: alarmRc.blockNumber,
    contracts: {
      Alarm: { address: alarm.target, args: alarmArgs.map(String) },
      Registry: { address: registry.target, args: [alarm.target] },
      VaultValidator: { address: vault.target, args: [alarm.target, registry.target], block: vaultRc.blockNumber },
    },
    alarm: { seed, thresholdTier: threshold, revealDelay: delay, guardian, points: pts },
    funded,
    entryPoint: "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
  };
  const dir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${chainId}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log("wrote", path.relative(process.cwd(), file));
}

main().catch((e) => { console.error(e); process.exit(1); });
