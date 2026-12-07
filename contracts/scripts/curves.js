// Curve parameters for the Alarm tiers (SEC 2 / NIST). All three are short Weierstrass with a = p - 3.
// Checked by scripts/check-curves.js: G on the curve, n·G = infinity, p ≡ 3 (mod 4) where relevant.
const CURVES = [
  {
    name: "secp160r1", bits: 160,
    p: 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF7FFFFFFFn,
    a: 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF7FFFFFFCn,
    b: 0x1C97BEFC54BD7A8B65ACF89F81D4D4ADC565FA45n,
    gx: 0x4A96B5688EF573284664698968C38BB913CBFC82n,
    gy: 0x23A628553168947D59DCC912042351377AC5FB32n,
    n: 0x0100000000000000000001F4C8F927AED3CA752257n,
  },
  {
    name: "secp192r1", bits: 192,
    p: 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFFFFFFFFFFFFn,
    a: 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFFFFFFFFFFFCn,
    b: 0x64210519E59C80E70FA7E9AB72243049FEB8DEECC146B9B1n,
    gx: 0x188DA80EB03090F67CBF20EB43A18800F4FF0AFD82FF1012n,
    gy: 0x07192B95FFC8DA78631011ED6B24CDD573F977A11E794811n,
    n: 0xFFFFFFFFFFFFFFFFFFFFFFFF99DEF836146BC9B1B4D22831n,
  },
  {
    name: "secp224r1", bits: 224,
    p: 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF000000000000000000000001n,
    a: 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFFFFFFFFFFFFFFFFFFFEn,
    b: 0xB4050A850C04B3ABF54132565044B0B7D7BFD8BA270B39432355FFB4n,
    gx: 0xB70E0CBD6BB4BF7F321390B94A03C1D356C21122343280D6115C1D21n,
    gy: 0xBD376388B5F723FB4C22DFE6CD4375A05A07476444D5819985007E34n,
    n: 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFF16A2E0B8F03E13DD29455C5C2A3Dn,
  },
];

const mod = (x, m) => ((x % m) + m) % m;
function powmod(b, e, m) { let r = 1n; b = mod(b, m); while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; }
const inv = (x, p) => powmod(x, p - 2n, p);
function add(c, P, Q) {
  if (!P) return Q; if (!Q) return P;
  const { p, a } = c;
  if (P[0] === Q[0]) {
    if (mod(P[1] + Q[1], p) === 0n) return null;
    const l = mod((3n * P[0] * P[0] + a) * inv(2n * P[1], p), p);
    const x = mod(l * l - 2n * P[0], p); return [x, mod(l * (P[0] - x) - P[1], p)];
  }
  const l = mod((Q[1] - P[1]) * inv(Q[0] - P[0], p), p);
  const x = mod(l * l - P[0] - Q[0], p); return [x, mod(l * (P[0] - x) - P[1], p)];
}
function mul(c, k, P = [c.gx, c.gy]) { let R = null, A = P; while (k > 0n) { if (k & 1n) R = add(c, R, A); A = add(c, A, A); k >>= 1n; } return R; }
const rhs = (c, x) => mod(x * x * x + c.a * x + c.b, c.p);
const isQR = (c, v) => v === 0n || powmod(v, (c.p - 1n) / 2n, c.p) === 1n;
// Tonelli-Shanks (secp224r1 has p ≡ 1 mod 4)
function sqrt(c, v) {
  const p = c.p; if (v === 0n) return 0n;
  if (p % 4n === 3n) return powmod(v, (p + 1n) / 4n, p);
  let q = p - 1n, s = 0n; while (q % 2n === 0n) { q /= 2n; s++; }
  let z = 2n; while (powmod(z, (p - 1n) / 2n, p) !== p - 1n) z++;
  let m = s, cc = powmod(z, q, p), t = powmod(v, q, p), r = powmod(v, (q + 1n) / 2n, p);
  while (t !== 1n) { let i = 0n, t2 = t; while (t2 !== 1n) { t2 = (t2 * t2) % p; i++; }
    const b = powmod(cc, 1n << (m - i - 1n), p); m = i; cc = (b * b) % p; t = (t * cc) % p; r = (r * b) % p; }
  return r;
}
module.exports = { CURVES, mod, powmod, add, mul, rhs, isQR, sqrt };
