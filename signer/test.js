// Checks the JS signer against vectors.json (and that recover(sign(m)) == pkHash).
const assert = require("assert"), w = require("./wots"), { vectors } = require("./vectors.json");
for (const v of vectors) {
  const d = w.domain(v.chainId, v.verifier, v.account);
  assert.strictEqual(w.tweak(d, v.keyIndex), v.tweak, v.name + " tweak");
  assert.strictEqual(w.publicKeyHash(v.seed, d, v.keyIndex), v.pkHash, v.name + " pkHash");
  assert.strictEqual(w.sign(v.seed, d, v.keyIndex, v.message), v.signature, v.name + " signature");
  assert.strictEqual(w.recover(d, v.keyIndex, v.message, v.signature), v.pkHash, v.name + " recover");
  assert.strictEqual(w.signUserOp(v.seed, d, v.keyIndex, v.userOp.userOpHash).signature, v.userOp.signature, v.name + " userOp");
}
console.log("ok", vectors.length, "vectors");
