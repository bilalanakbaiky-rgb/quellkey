// Browser port of chain/lib/wots.js — same scheme as contracts/lib/WOTSPlus.sol (WOTS+, w = 16, keccak256).
// A one-time key lives in a domain { chainId, verifier, account }; the verifier is the VaultValidator address.
import { ethers } from "./chain.js";
const { keccak256, getBytes, concat, hexlify, zeroPadValue, toBeHex, randomBytes } = ethers;

export const CHAINS = 67, STEPS = 15, SIG_LEN = 2144, FLIPPED_SIG_LEN = 2176;
const k = (b) => getBytes(keccak256(b));
const u8 = (n) => Uint8Array.of(n);
const u256 = (n) => getBytes(zeroPadValue(toBeHex(BigInt(n)), 32));

export function domain(chainId, verifier, account) {
  if (chainId === undefined || chainId === null) throw new Error("chainId required");
  if (!ethers.isAddress(verifier)) throw new Error("The vault address is not known yet.");
  if (!ethers.isAddress(account)) throw new Error("Bad account address.");
  return { chainId: BigInt(chainId), verifier: ethers.getAddress(verifier), account: ethers.getAddress(account) };
}
const asDomain = (d) => { if (!d || typeof d !== "object") throw new Error("key domain required"); return domain(d.chainId, d.verifier, d.account); };

/** keccak256(uint256 chainId ‖ address verifier ‖ address account ‖ uint256 keyIndex) */
export function tweak(dom, keyIndex) {
  const d = asDomain(dom);
  return k(concat([u256(d.chainId), getBytes(d.verifier), getBytes(d.account), u256(keyIndex)]));
}
export function digits(message) {
  const m = getBytes(message), d = new Array(CHAINS); let cs = 0;
  for (let i = 0; i < 32; i++) { d[2 * i] = m[i] >> 4; d[2 * i + 1] = m[i] & 15; }
  for (let i = 0; i < 64; i++) cs += STEPS - d[i];
  d[64] = (cs >> 8) & 15; d[65] = (cs >> 4) & 15; d[66] = cs & 15;
  return d;
}
const F = (t, i, j, v) => k(concat([t, u8(i), u8(j), v]));
const run = (t, i, v, from, to) => { for (let j = from; j < to; j++) v = F(t, i, j, v); return v; };
const sk = (seed, t, i) => k(concat([getBytes(seed), t, u8(i)]));

export function publicKeyHash(seed, dom, keyIndex) {
  const t = tweak(dom, keyIndex), pk = [];
  for (let i = 0; i < CHAINS; i++) pk.push(run(t, i, sk(seed, t, i), 0, STEPS));
  return keccak256(concat(pk));
}
export function sign(seed, dom, keyIndex, message) {
  const t = tweak(dom, keyIndex), d = digits(message), parts = [];
  for (let i = 0; i < CHAINS; i++) parts.push(run(t, i, sk(seed, t, i), 0, d[i]));
  return hexlify(concat(parts));
}
export function recover(dom, keyIndex, message, sig) {
  const s = getBytes(sig); if (s.length !== SIG_LEN) throw new Error("signature must be 2144 bytes");
  const t = tweak(dom, keyIndex), d = digits(message), pk = [];
  for (let i = 0; i < CHAINS; i++) pk.push(run(t, i, s.slice(32 * i, 32 * i + 32), d[i], STEPS));
  return keccak256(concat(pk));
}
export function signUserOp(seed, dom, keyIndex, userOpHash) {
  const next = publicKeyHash(seed, dom, Number(keyIndex) + 1);
  const message = keccak256(concat([userOpHash, next]));
  return { signature: hexlify(concat([next, sign(seed, dom, keyIndex, message)])), nextPkHash: next, message };
}
export const generateSeed = () => hexlify(randomBytes(32));
