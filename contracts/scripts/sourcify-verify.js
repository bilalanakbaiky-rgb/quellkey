// Verifies the mainnet contracts on Sourcify (API v2). Blockscout reads Sourcify, so this also works
// when robinhoodchain.blockscout.com blocks scripts with a Cloudflare challenge.
//   node scripts/sourcify-verify.js            (chain 4663, addresses from deployments/4663.json)
const fs = require("fs");
const path = require("path");
const API = "https://sourcify.dev/server";
const CHAIN = process.argv[2] || "4663";
const IN = path.join(__dirname, "..", "verify-input");
const dep = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", `${CHAIN}.json`), "utf8"));
const COMPILER = "0.8.24+commit.e11b9ed9";
const JOBS = [
  ["Alarm", "contracts/Alarm.sol:Alarm"],
  ["Registry", "contracts/Registry.sol:Registry"],
  ["VaultValidator", "contracts/VaultValidator.sol:VaultValidator"],
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const find = (name) => {
  const c = dep.contracts || dep;
  const v = c[name] || c[name[0].toLowerCase() + name.slice(1)];
  return typeof v === "string" ? v : v && v.address;
};

(async () => {
  for (const [name, id] of JOBS) {
    const address = find(name);
    if (!address) { console.log(name, "→ no address in deployments"); continue; }
    const have = await fetch(`${API}/v2/contract/${CHAIN}/${address}`).then((r) => r.json()).catch(() => ({}));
    if (have.match) { console.log(name, address, "→ already verified:", have.match); continue; }
    const stdJsonInput = JSON.parse(fs.readFileSync(path.join(IN, `${name}.json`), "utf8"));
    const res = await fetch(`${API}/v2/verify/${CHAIN}/${address}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stdJsonInput, compilerVersion: COMPILER, contractIdentifier: id }),
    });
    const body = await res.json();
    if (!body.verificationId) { console.log(name, address, "→ HTTP", res.status, JSON.stringify(body)); continue; }
    let job;
    for (let i = 0; i < 60; i++) {
      await sleep(3000);
      job = await fetch(`${API}/v2/verify/${body.verificationId}`).then((r) => r.json());
      if (job.isJobCompleted) break;
    }
    console.log(name, address, "→", job.error ? "FAILED " + JSON.stringify(job.error) : "verified: " + (job.contract && job.contract.match));
  }
})();
