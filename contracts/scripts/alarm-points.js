// Derive the three Alarm challenge points from a public seed (hash onto the curve).
//   node scripts/alarm-points.js [seedHex] [--out deployments/alarm-points.json]
// With no seed a fresh random one is drawn. For mainnet use a seed nobody could have chosen in
// advance — e.g. keccak256 of a future L1 block hash announced beforehand — and publish how it was made.
const fs = require("fs");
const path = require("path");
const { keccak_256 } = require("@noble/hashes/sha3");
const { randomBytes } = require("@noble/hashes/utils");
const { CURVES, rhs, isQR, sqrt, mod } = require("./curves");

const EXAMPLE_SEED = "0x" + "00".repeat(31) + "01";

function hex(b) { return "0x" + Buffer.from(b).toString("hex"); }

function derive(seedHex) {
  const seed = Buffer.from(seedHex.replace(/^0x/, ""), "hex");
  if (seed.length !== 32) throw new Error("seed must be 32 bytes");
  return CURVES.map((c, t) => {
    for (let counter = 0; counter < 10000; counter++) {
      const ctr = Buffer.alloc(4); ctr.writeUInt32BE(counter);
      const h = keccak_256(Buffer.concat([seed, Buffer.from([t]), ctr]));
      const x = mod(BigInt(hex(h)), c.p);
      const r = rhs(c, x);
      if (r === 0n || !isQR(c, r)) continue;
      let y = sqrt(c, r);
      if (y > c.p - y) y = c.p - y;
      if (mod(y * y, c.p) !== r) throw new Error("sqrt failed");
      return { tier: t, curve: c.name, counter, qx: "0x" + x.toString(16), qy: "0x" + y.toString(16) };
    }
    throw new Error("no point found");
  });
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const oi = args.indexOf("--out");
  const out = oi >= 0 ? args.splice(oi, 2)[1] : null;
  const seed = args[0] || hex(randomBytes(32));
  const points = derive(seed);
  const res = { seed, example: seed.toLowerCase() === EXAMPLE_SEED, points };
  console.log(JSON.stringify(res, null, 2));
  if (out) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(res, null, 2)); console.error("wrote", out); }
}

module.exports = { derive, EXAMPLE_SEED };
