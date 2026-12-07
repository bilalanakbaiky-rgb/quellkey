# Quellkey

A post-quantum backup key for the wallet you already use, on Robinhood Chain.

You commit the hash of a hash-based (WOTS+, keccak256) one-time public key onchain today. If a public alarm proves that elliptic-curve keys are breaking, ERC-7579 smart accounts with the Quellkey vault switch to that backup key and their old ECDSA key stops working. Same address, same assets.

- Site: https://quellkey.xyz · App: https://quellkey.xyz/app · Docs: https://quellkey.xyz/docs
- Live checks in your browser: https://quellkey.xyz/proof
- X: [@Quellkey](https://x.com/Quellkey) · Telegram: https://t.me/quellkey

> **Status: not externally audited.** The contracts went through an internal security review ([contracts/SECURITY-REVIEW.md](contracts/SECURITY-REVIEW.md)) and 39 tests, which is not a substitute for an audit. Treat v1 as experimental and only commit what you can afford to get wrong.

## Mainnet (Robinhood Chain, chain id 4663)

| Contract | Address | Source |
|---|---|---|
| Alarm | `0xe905FDc191f36bDc9839192497205662D5ae0485` | [Sourcify exact match](https://repo.sourcify.dev/4663/0xe905FDc191f36bDc9839192497205662D5ae0485) |
| Registry | `0x43bDcF1DEa3A820caC06473CD4cEa21A3588D4b3` | [Sourcify exact match](https://repo.sourcify.dev/4663/0x43bDcF1DEa3A820caC06473CD4cEa21A3588D4b3) |
| VaultValidator | `0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d` | [Sourcify partial match](https://repo.sourcify.dev/4663/0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d) (same runtime code, metadata hash differs) |

Start block 131,539,767. Threshold tier 1 (secp192r1). Reveal delay 20 L1 blocks. Guardian: `0x000000000000000000000000000000000000dEaD` (none). No owner, no admin, no upgrade, no pause. Full record: [contracts/deployments/4663.json](contracts/deployments/4663.json), runbook: [contracts/MAINNET.md](contracts/MAINNET.md).

The Alarm's bounty points come from a public seed: keccak256 of the hash of Ethereum L1 block 26,571,878 ([contracts/deployments/seed-4663.txt](contracts/deployments/seed-4663.txt)). Nobody, including us, knows the discrete logs. `contracts/scripts/alarm-points.js` recomputes them, and the constructor re-checks the derivation.

Testnet (46630) deployments: [contracts/deployments/46630.json](contracts/deployments/46630.json), plus end-to-end runs on the real EntryPoint v0.7 with the ERC-7579 reference account ([e2e-46630.json](contracts/deployments/e2e-46630.json)) and ZeroDev Kernel v3.0 / v3.1 ([kernel-46630.json](contracts/deployments/kernel-46630.json)).

## Repository

| Folder | What it is |
|---|---|
| [`contracts/`](contracts) | Solidity (`Alarm`, `Registry`, `VaultValidator`, libraries `WOTSPlus`, `ShortWeierstrass`), Hardhat tests, deploy / verify / keeper scripts, deployment records |
| [`signer/`](signer) | Standalone WOTS+ signer and CLI (Node), plus published test vectors checked against the Solidity verifier |
| [`site/`](site) | The static site and app served at quellkey.xyz (plain HTML + ES modules, ethers v6) |
| [`worker/`](worker) | The Cloudflare Worker that serves the site and relays RPC calls (`/rpc/mainnet`) with a short edge cache |

## Run the tests

```bash
cd contracts
npm ci
npm test          # 39 tests: WOTS JS <-> Solidity, curve math, Alarm, Registry, every vault mode,
                  # fuzzing, the real EntryPoint v0.7 with ERC-7562 opcode traces, signer vectors
```

Deeper fuzzing: `FUZZ_RUNS=500 npm test`.

## Check the signer

```bash
cd signer
npm install
npm test          # JS signer vs vectors.json
node cli.js       # help
```

The vectors in [`signer/vectors.json`](signer/vectors.json) use public test seeds; `contracts/test/vectors.test.js` checks every one against `WOTSPlus.sol`. Never use those seeds for real funds.

## The scheme in one paragraph

WOTS+ with w = 16 and n = 32 bytes: 64 message chains plus 3 checksum chains, 15 steps each, all keccak256. Every key lives in a domain `tweak = keccak256(chainId ‖ verifier ‖ account ‖ keyIndex)`, so the same seed on another chain, vault or account gives unrelated keys. A signature is 2,144 bytes; after the flip a userOp signature is 2,176 bytes (`nextPkHash ‖ WOTS(keccak256(userOpHash ‖ nextPkHash))`), so every signature names the next key and the vault rotates to it. Details: https://quellkey.xyz/docs#scheme

## Gas (measured)

| What | Gas |
|---|---|
| WOTS+ verify | ~85k – 165k |
| Flipped `validateUserOp` (tx total, test run) | ~178k |
| Full flipped userOp | ~240k – 250k |
| Deploy an account and set its key | ~430k |

## Run a keeper

Flipping is permissionless once the alarm has tripped: anyone can call `flipForMany`. `contracts/scripts/keeper.js` watches the Alarm and flips every installed account in batches (optional Telegram alerts). See the header of that file and the "Keeper" section of [MAINNET.md](contracts/MAINNET.md).

## Known limits

Read [https://quellkey.xyz/security](https://quellkey.xyz/security) before using it. In short: other validators, executors or Safe owner signatures bypass the vault, so Quellkey must be the only way into the account; WOTS+ keys are one-time; ERC-1271 off-chain signatures stop working after the flip; a quiet break with no bounty claim would not trip the alarm.

## Security

See [SECURITY.md](SECURITY.md). Please report vulnerabilities privately.

## License

[MIT](LICENSE). `contracts/contracts/compat/` contains test-only copies of the ERC-7579 reference implementation (MIT) and the ERC-4337 v0.7 EntryPoint import.
