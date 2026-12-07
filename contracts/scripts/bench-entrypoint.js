// Adds real EntryPoint v0.7 numbers to bench/bench.json: runs test/compat.test.js (reference ERC-7579 account,
// handleOps through the real EntryPoint) and reads the actualGasUsed it logs.
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const out = execSync("npx hardhat test test/compat.test.js", { cwd: path.join(__dirname, ".."), encoding: "utf8", shell: true });
const num = (re) => { const m = out.match(re); if (!m) throw new Error("not found: " + re); return Number(m[1]); };
const f = path.join(__dirname, "..", "bench", "bench.json");
const b = JSON.parse(fs.readFileSync(f, "utf8"));
b.entryPoint = {
  deployAndSetKey: num(/deploy \+ set backup key: actualGasUsed (\d+)/),
  flippedUserOp: num(/flipped WOTS userOp: actualGasUsed (\d+)/),
  what: "actualGasUsed of full userOps through EntryPoint v0.7 with the ERC-7579 reference account (test/compat.test.js)",
};
fs.writeFileSync(f, JSON.stringify(b, null, 2) + "\n");
console.log(b.entryPoint);
