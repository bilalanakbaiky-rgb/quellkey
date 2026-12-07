# @quellkey/signer

Standalone WOTS+ signer for Quellkey (w = 16, n = 32, keccak256, 67 chains). Same scheme, byte for byte, as `contracts/contracts/lib/WOTSPlus.sol`; `vectors.json` is checked against both this code and the Solidity verifier.

**Unaudited. Keys are one-time: never sign two different messages with the same key index.**

```bash
npm install
npm test                                   # JS signer vs vectors.json
node cli.js seed                           # fresh 32-byte seed (do this offline)

export QUELLKEY_SEED=0x...                 # read from the environment, never from argv
node cli.js keyhash --chain 4663 --verifier 0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d --account 0xYOUR_ACCOUNT --index 0
node cli.js sign-userop --chain 4663 --verifier 0xB40E... --account 0xYOUR_ACCOUNT --index 3 --userop-hash 0x...
```

As a library:

```js
const w = require("./wots");
const d = w.domain(4663, "0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d", account);
const pkHash = w.publicKeyHash(seed, d, 0);           // what goes onchain
const { signature, nextPkHash } = w.signUserOp(seed, d, keyIndex, userOpHash);  // 2,176 bytes
```

The browser version used by quellkey.xyz is `site/js/wots.js` (ES module, same functions).

`npm run vectors` regenerates `vectors.json` from fixed public test seeds.
