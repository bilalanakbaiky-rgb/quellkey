// Builds vectors.json: fixed, PUBLIC test seeds (never use them for real funds) -> key hashes, signatures, userOp signatures.
const fs = require("fs"), w = require("./wots");
const { keccak_256 } = require("@noble/hashes/sha3");
const h = (s) => w.bytesToHex(keccak_256(new TextEncoder().encode(s)));
const cases = [
  { name: "mainnet-vault-index0", seed: h("quellkey test vector seed 1"), chainId: 4663, verifier: "0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d", account: "0x1111111111111111111111111111111111111111", keyIndex: 0, message: h("message 1") },
  { name: "mainnet-vault-index7", seed: h("quellkey test vector seed 1"), chainId: 4663, verifier: "0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d", account: "0x1111111111111111111111111111111111111111", keyIndex: 7, message: h("message 2") },
  { name: "testnet-other-account", seed: h("quellkey test vector seed 2"), chainId: 46630, verifier: "0x2222222222222222222222222222222222222222", account: "0x3333333333333333333333333333333333333333", keyIndex: 0, message: "0x" + "00".repeat(32) },
  { name: "all-ff-message", seed: h("quellkey test vector seed 3"), chainId: 4663, verifier: "0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d", account: "0x4444444444444444444444444444444444444444", keyIndex: 1, message: "0x" + "ff".repeat(32) },
];
const out = cases.map((c) => {
  const d = w.domain(c.chainId, c.verifier, c.account);
  const sig = w.sign(c.seed, d, c.keyIndex, c.message);
  const op = w.signUserOp(c.seed, d, c.keyIndex, c.message);
  return { ...c, tweak: w.tweak(d, c.keyIndex), digits: w.digits(c.message), pkHash: w.publicKeyHash(c.seed, d, c.keyIndex), signature: sig, userOp: { userOpHash: c.message, ...op } };
});
fs.writeFileSync(__dirname + "/vectors.json", JSON.stringify({ note: "Public test seeds. Never use these seeds for real funds.", scheme: "WOTS+ w=16, n=32, keccak256, 67 chains", vectors: out }, null, 2) + "\n");
console.log("wrote", out.length, "vectors");
