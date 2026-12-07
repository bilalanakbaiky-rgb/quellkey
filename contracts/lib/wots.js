// Quellkey WOTS+ (w = 16) on keccak256 — byte-for-byte the scheme in contracts/lib/WOTSPlus.sol.
// Works in Node (CommonJS) and is mirrored by site/js/wots.js for the browser.
//
// A one-time key lives in a domain: { chainId, verifier, account }. The verifier is the VaultValidator address.
// The same seed in another domain gives unrelated keys, so a seed reused on another chain cannot leak
// a second signature for the same key.
const { keccak_256 } = require("@noble/hashes/sha3");
const { randomBytes } = require("@noble/hashes/utils");

const CHAINS = 67, MSG_CHAINS = 64, STEPS = 15, SIG_LEN = 2144, FLIPPED_SIG_LEN = 2176;

const hexToBytes = (h) => { h = h.replace(/^0x/, ""); if (h.length % 2) throw new Error("odd hex"); const b = new Uint8Array(h.length / 2); for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i * 2, 2), 16); return b; };
const bytesToHex = (b) => "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const concat = (...a) => { const out = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let o = 0; for (const x of a) { out.set(x, o); o += x.length; } return out; };
const u256 = (n) => hexToBytes(BigInt(n).toString(16).padStart(64, "0"));
const b32 = (x) => { const b = typeof x === "string" ? hexToBytes(x) : x; if (b.length !== 32) throw new Error("need 32 bytes"); return b; };
const addr = (a) => { const b = hexToBytes(String(a)); if (b.length !== 20) throw new Error("bad address"); return b; };

/** { chainId, verifier, account } — checked and normalised. */
function domain(chainId, verifier, account) {
  if (chainId === undefined || chainId === null) throw new Error("chainId required");
  addr(verifier); addr(account);
  return { chainId: BigInt(chainId), verifier: String(verifier), account: String(account) };
}
const asDomain = (d) => { if (!d || typeof d !== "object") throw new Error("key domain { chainId, verifier, account } required"); return domain(d.chainId, d.verifier, d.account); };

/** keccak256(uint256 chainId ‖ address verifier ‖ address account ‖ uint256 keyIndex) */
function tweak(dom, keyIndex) {
  const d = asDomain(dom);
  return keccak_256(concat(u256(d.chainId), addr(d.verifier), addr(d.account), u256(keyIndex)));
}

/** 67 base-16 digits of a 32-byte message, checksum last (most significant first). */
function digits(message) {
  const m = b32(message), d = new Array(CHAINS); let cs = 0;
  for (let i = 0; i < 32; i++) { d[2 * i] = m[i] >> 4; d[2 * i + 1] = m[i] & 15; }
  for (let i = 0; i < MSG_CHAINS; i++) cs += STEPS - d[i];
  d[64] = (cs >> 8) & 15; d[65] = (cs >> 4) & 15; d[66] = cs & 15;
  return d;
}

function F(t, i, j, v) { return keccak_256(concat(t, Uint8Array.of(i), Uint8Array.of(j), v)); }
function chain(t, i, v, from, to) { for (let j = from; j < to; j++) v = F(t, i, j, v); return v; }
function sk(seed, t, i) { return keccak_256(concat(b32(seed), t, Uint8Array.of(i))); }

/** Public-key hash for (seed, domain, keyIndex). */
function publicKeyHash(seed, dom, keyIndex) {
  const t = tweak(dom, keyIndex), pk = [];
  for (let i = 0; i < CHAINS; i++) pk.push(chain(t, i, sk(seed, t, i), 0, STEPS));
  return bytesToHex(keccak_256(concat(...pk)));
}

/** Raw 2,144-byte WOTS+ signature of a 32-byte message. */
function sign(seed, dom, keyIndex, message) {
  const t = tweak(dom, keyIndex), d = digits(message), parts = [];
  for (let i = 0; i < CHAINS; i++) parts.push(chain(t, i, sk(seed, t, i), 0, d[i]));
  return concat(...parts);
}

/** Public-key hash implied by a signature (what the contract computes). */
function recover(dom, keyIndex, message, sig) {
  const s = typeof sig === "string" ? hexToBytes(sig) : sig;
  if (s.length !== SIG_LEN) throw new Error("signature must be 2144 bytes");
  const t = tweak(dom, keyIndex), d = digits(message), pk = [];
  for (let i = 0; i < CHAINS; i++) pk.push(chain(t, i, s.slice(32 * i, 32 * i + 32), d[i], STEPS));
  return bytesToHex(keccak_256(concat(...pk)));
}

/** The 2,176-byte userOp.signature for a flipped account: nextPkHash ‖ WOTS(keccak(userOpHash ‖ nextPkHash)). */
function signUserOp(seed, dom, keyIndex, userOpHash) {
  const next = publicKeyHash(seed, dom, Number(keyIndex) + 1);
  const message = keccak_256(concat(b32(userOpHash), hexToBytes(next)));
  const sig = concat(hexToBytes(next), sign(seed, dom, keyIndex, message));
  return { signature: bytesToHex(sig), nextPkHash: next, message: bytesToHex(message) };
}

function generateSeed() { return bytesToHex(randomBytes(32)); }

module.exports = { CHAINS, MSG_CHAINS, STEPS, SIG_LEN, FLIPPED_SIG_LEN, domain, tweak: (d, i) => bytesToHex(tweak(d, i)), digits, publicKeyHash, sign: (s, d, i, m) => bytesToHex(sign(s, d, i, m)), recover, signUserOp, generateSeed, hexToBytes, bytesToHex };
