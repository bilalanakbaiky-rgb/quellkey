const { CURVES, mul, rhs, mod } = require("./curves");
let ok = true;
for (const c of CURVES) {
  const onCurve = mod(c.gy * c.gy, c.p) === rhs(c, c.gx);
  const order = mul(c, c.n) === null;
  const k = 123456789n, P = mul(c, k), Q = mul(c, k + c.n);
  console.log(c.name, "G on curve:", onCurve, "| n·G = O:", order, "| (k+n)G = kG:", P[0] === Q[0] && P[1] === Q[1], "| p mod 4 =", c.p % 4n);
  ok = ok && onCurve && order;
}
process.exit(ok ? 0 : 1);
