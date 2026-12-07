#!/usr/bin/env node
// quellkey-signer: offline WOTS+ tool for Quellkey. Same scheme as contracts/lib/WOTSPlus.sol.
// The seed is read from the QUELLKEY_SEED environment variable, never from the command line,
// so it does not end up in your shell history. Run it on an offline machine for real keys.
const w = require("./wots");

const HELP = `quellkey-signer <command> [options]

Commands
  seed                                   print a fresh random 32-byte seed
  keyhash  --chain N --verifier 0x.. --account 0x.. --index K
                                         public-key hash for that key (what goes onchain)
  sign-userop --chain N --verifier 0x.. --account 0x.. --index K --userop-hash 0x..
                                         2,176-byte userOp.signature for a flipped account
  recover  --chain N --verifier 0x.. --account 0x.. --index K --message 0x.. --sig 0x..
                                         public-key hash implied by a raw 2,144-byte signature

Seed: export QUELLKEY_SEED=0x… (64 hex characters). Never paste it into a website or chat.
Never sign two different messages with the same key index: WOTS+ keys are one-time.`;

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) o[argv[i].slice(2)] = argv[++i];
  return o;
}
function need(o, k) { if (o[k] === undefined) { console.error(`missing --${k}`); process.exit(2); } return o[k]; }
function seed() {
  const s = process.env.QUELLKEY_SEED;
  if (!s || !/^0x[0-9a-fA-F]{64}$/.test(s)) { console.error("set QUELLKEY_SEED=0x… (32 bytes)"); process.exit(2); }
  return s;
}
const dom = (o) => w.domain(need(o, "chain"), need(o, "verifier"), need(o, "account"));

const [cmd, ...rest] = process.argv.slice(2), o = args(rest);
switch (cmd) {
  case "seed": console.log(w.generateSeed()); break;
  case "keyhash": console.log(w.publicKeyHash(seed(), dom(o), Number(need(o, "index")))); break;
  case "sign-userop": console.log(JSON.stringify(w.signUserOp(seed(), dom(o), Number(need(o, "index")), need(o, "userop-hash")), null, 2)); break;
  case "recover": console.log(w.recover(dom(o), Number(need(o, "index")), need(o, "message"), need(o, "sig"))); break;
  default: console.log(HELP); process.exit(cmd ? 2 : 0);
}
