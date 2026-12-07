# Quellkey: a hash-based backup key that takes over when a public alarm trips

*Design notes. Not externally audited. Everything below is checkable in this repository.*

## TL;DR

- An ERC-7579 validator module keeps an ECDSA owner key **and** the hash of a WOTS+ (keccak256, w = 16) one-time public key.
- Before the switch, the account behaves like any ECDSA account. After it, **only** WOTS+ signatures validate. Every signature names the next key, so the chain of one-time keys rotates itself.
- The switch is triggered either by the owner at any time, or by anyone once an immutable onchain **Alarm** trips. The Alarm holds three discrete-log bounties on small standard curves (secp160r1, secp192r1, secp224r1). The points are derived from a public L1 block hash, so nobody knows their keys.
- Deployed on Robinhood Chain (an Arbitrum-based L2, chain id 4663) with no owner, no upgrade and no pause. A full flipped userOp through EntryPoint v0.7 costs about 242k gas. WOTS+ verification has a median of about 99k gas.
- This is v1 of an experiment. We'd like feedback on the alarm design, the signature binding, and the ERC-7562 handling.

## Motivation

Most proposals for post-quantum accounts ask users to move to a new account type or a new signature scheme today and pay for it on every transaction. Lattice verifiers on the EVM cost millions of gas per signature (see the comparison below), and users have little reason to migrate before there is a visible threat.

We wanted the opposite trade-off:

1. **Pay almost nothing now.** Keep signing with ECDSA. Store one hash onchain (about 96k gas, once).
2. **Pay more only when it matters.** After the switch, each userOp carries a 2,176-byte hash-based signature. That is expensive compared with ECDSA but cheap compared with lattice schemes, and it relies only on keccak256.
3. **Same address, same assets.** No migration transaction has to race an attacker after the fact.

The hard part is the trigger: who decides that "it matters now"?

## The Alarm

`Alarm.sol` is an immutable contract with three tiers. Each tier is a point `Q` on a standard short-Weierstrass curve:

| Tier | Curve | Order |
|---|---|---|
| 0 | secp160r1 | ~2^160 |
| 1 | secp192r1 | ~2^192 |
| 2 | secp224r1 | ~2^224 |

Anyone can claim a tier by revealing `k` with `k·G = Q`. The contract checks this itself with an onchain scalar multiplication. Claiming pays that tier's bounty. Anyone can add ETH to a tier with `fund(tier)`.

The mainnet deployment has `thresholdTier = 1`. A break of secp192r1 or secp224r1 trips the flag; a break of secp160r1 alone pays its bounty but does not trip it. The flag can never be reset.

**Points nobody knows.** Points are hashed onto the curve from a public seed: `x = keccak256(seed ‖ tier ‖ counter) mod p`, with the smallest counter for which `x³ + ax + b` is a square, and the smaller root as `y`. The seed is keccak256 of the hash of Ethereum L1 block 26,571,878, a finalized block taken at deploy time. Because the points are hashed onto the curve, nobody, including the deployer, learns their discrete logs, whatever the seed. The public block hash only shows the seed was not hand-picked.

The constructor re-checks every step. For each skipped counter it verifies a quadratic non-residue by Euler's criterion. The deployer therefore cannot substitute a point whose discrete log it knows. `scripts/alarm-points.js` recomputes the points off-chain.

**Front-running.** Claims are commit–reveal. The commit is `keccak256(k ‖ claimer ‖ salt)`, and the reveal must wait `revealDelay` blocks (20 L1 blocks on this chain). Because the claimer's address is inside the hash, an answer seen in the mempool at reveal time cannot be redirected.

**Guardian.** The contract has an optional guardian that can trip the flag once. On mainnet it is set to `0x…dEaD`, so the guardian is effectively disabled.

**What the Alarm is and isn't.** It is a public, credibly neutral signal that cryptanalysis of elliptic-curve discrete logs, quantum or classical, has reached a level that 192-bit curves no longer hold. It is not a proof that secp256k1 is broken, and it is not early in an absolute sense. Its main weaknesses are listed in the limitations section below.

## The vault

`VaultValidator.sol` is one ERC-7579 validator (module type 1) shared by every account. Per account it stores `owner`, `flipped`, `keyIndex` and `pqKeyHash`.

**Before the flip.** `validateUserOp` checks the owner's ECDSA signature over `userOpHash`. The account can:
- set or replace its backup key with `resetBackupKey`, which restarts at key index 0 and is also recorded in the Registry;
- change its owner with `setOwner`.

**The flip.** It is permanent and can happen in three ways:
- `flip()` by the account itself, at any time;
- `flipFor(account)` by the owner at any time, or by anyone once the Alarm has tripped;
- `flipForMany(accounts[])` for keepers. This requires a tripped Alarm and silently skips accounts that are not installed, already flipped, or have no backup key.

Accounts without a backup key are never flipped, because flipping them would lock them for good. `flipForMany` costs about 10k gas per account in a batch of 70.

**After the flip.** `userOp.signature` must be exactly 2,176 bytes:

```
bytes 0..31      nextPkHash   (hash of the key for keyIndex + 1)
bytes 32..2175   WOTS+ signature over keccak256(userOpHash ‖ nextPkHash)
```

If the recovered public-key hash matches `pqKeyHash`, the module stores `nextPkHash`, increments `keyIndex` and returns success. Because each signature commits to its successor, the account never needs a separate rotation transaction, and an old key is never accepted twice.

### WOTS+ parameters

The scheme uses w = 16 and n = 32 bytes: 64 message chains plus 3 checksum chains (67 in total), with 15 steps each. Every hash is keccak256:

```
T       = keccak256(chainId ‖ verifier ‖ account ‖ keyIndex)     tweak
sk[i]   = keccak256(seed ‖ T ‖ i)
F(i,j,v)= keccak256(T ‖ i ‖ j ‖ v)                               step j of chain i
pk[i]   = F^15(sk[i])
pkHash  = keccak256(pk[0] ‖ … ‖ pk[66])
```

The tweak binds each one-time key to one chain, one verifier contract, one account and one index. The same seed therefore gives unrelated keys on another chain, on another verifier deployment, or for another account. This binding was added after our internal review found that an earlier draft did not include the chain id (finding F2 in `contracts/SECURITY-REVIEW.md`).

The verifier (`WOTSPlus.recoverPkHash`) is written in inline assembly. It reuses one 66-byte scratch buffer for `F` and finishes each chain from the revealed digit.

Security rests on the second-preimage and one-wayness properties of keccak256 at 256 bits. Against Grover-style attacks that leaves roughly 128-bit generic security. We do not claim more than that.

### ERC-4337 / ERC-7562 details

Two choices were driven by the validation rules:

- **The Registry write path is validation-safe.** `VaultValidator.onInstall` calls `Registry.commitFor`, and that may run inside the validation phase when the module is installed through `initCode`. The Registry therefore:
  - touches only storage associated with the account;
  - uses no banned opcodes (no `TIMESTAMP` or `NUMBER`);
  - only reads the Alarm.

  We test this with real EntryPoint v0.7 traces checked against the ERC-7562 opcode and storage rules.
- **Validation never reads the Alarm.** The flip is a separate transaction, so `validateUserOp` reads and writes only the module's own per-account storage.

`validateUserOp` also rejects calls where `msg.sender != userOp.sender`. Without this check, a third party could replay a signed userOp directly against the module to advance an account's key index (mempool griefing of one-time keys).

## Gas

All figures come from Hardhat with solc 0.8.24, viaIR and 200 optimizer runs. `npm run bench` reproduces them; the raw output is in `contracts/bench/bench.json`.

| Operation | Gas |
|---|---|
| `Registry.commit` (first backup key) | 96,191 |
| `Registry.rotate` | 39,758 |
| Vault install | 174,485 |
| ECDSA `validateUserOp` (before the flip) | 40,760 |
| WOTS+ verify, median over 300 random messages | 98,637 (84,042–113,232; worst case 165,357) |
| WOTS+ `validateUserOp`, median | 173,515 |
| Flipped userOp end to end, EntryPoint v0.7 | 241,977 |
| `flipForMany`, per account (batch 1 / 10 / 70) | 37,231 / 12,385 / 10,020 |
| Alarm `revealClaim` (160 / 192 / 224-bit) | 367,609 / 393,412 / 451,702 |

The signer is a small JS library with no dependencies beyond `@noble/hashes`. It generates a key in about 25 ms and signs a userOp in about 34 ms on a laptop.

### Context, not a ranking

The table below lists published figures from other open-source post-quantum signature verifiers on the EVM. They use different parameters, security levels and assumptions, and to our knowledge none of the Ethereum ones is externally audited (ours isn't either). We show them only to place the cost of a hash-based one-time scheme.

| Project | Scheme | Verify gas (their figures) |
|---|---|---|
| Quellkey | WOTS+ w=16, keccak256 | ~99k median |
| qvault (regitxx) | WOTS+ / XMSS, keccak256 | ~47.8k (~30.6k WOTS+C) |
| SPHINCS- (nconsigny) | SLH-DSA variants | ~39k–204k |
| NiceTry (RivaLabs) | FORS+C, SPHINCS- backup | ~35k main key, ~70k–268k backup |
| QCard (LimeChain) | Lamport / Falcon | ~297k Lamport, ~1.5M Falcon |
| ETHFALCON (ZKNox) | Falcon-512 variants | ~1.4M–3.8M |
| Kohaku pq-account | ECDSA + ML-DSA / Falcon | ~1.69M–8.4M |
| ETHDILITHIUM (ZKNox) | ML-DSA | ~4.9M–8.1M |

Lattice and stateless hash-based schemes are many-time. WOTS+ is one-time, and we pay for that with state, namely the key index and the forced rotation. That is a real design cost, not a free win.

## Closest related design: glaux

The nearest recent design we know of is glaux (bernalli), discussed on this forum as *"A standalone SLH-DSA verifier and a dormant post-quantum reserve for Ethereum accounts"*. Both designs keep classical signing cheap and hold a hash-based key in reserve that permanently switches the account at the same address. They make different trade-offs:

| | glaux v0.1.1 | Quellkey v1 |
|---|---|---|
| Reserve scheme | SLH-DSA-SHA2-128s (FIPS 205), stateless | WOTS+ w=16 on keccak256, one-time, self-rotating |
| Signature size | 7,856 bytes | 2,144 bytes (2,176 with the next-key hash) |
| Verify cost | ≥812k gas per `verifyPure` (their figure) | ~99k median |
| ERC-4337 after the switch | Above the userOp size and verification-gas limits; uses a native entry path | Fits: ~242k gas end to end through EntryPoint v0.7 |
| Who triggers the switch | The user, per network (no canary) | The owner at any time, or anyone once the onchain Alarm trips; keepers flip in batches |
| Reserve control before the switch | With ≥2 reserve keys, classical keys cannot replace them | The ECDSA owner can replace the backup key |
| Keys needed to switch | Two distinct reserve keys | The account's single backup key chain |
| Deployment | Local test bench only | Mainnet on one chain |
| Audit | None yet | None yet |

Where glaux is stronger:
- A stateless scheme has no index to manage, so a restored seed cannot be burned by signing twice.
- A classical-key compromise before the switch cannot rewrite the reserve. This is our limitation 2 below.
- A 2-of-n reserve survives the loss of a key.

Where Quellkey is stronger:
- A one-time scheme keeps post-switch transactions small enough for the ERC-4337 path.
- The switch can happen for every enrolled account on the chain without each user having to act, which narrows the window between a public break and the flip.

The two designs could also be combined: an alarm-triggered, keeper-driven flip in front of a stateless or 2-of-n reserve. Making the backup key immune to the classical owner, as glaux does, is the change we'd most like to bring into a v2.

## Limitations

These are the things we'd most like people to poke at:

1. **A quiet break doesn't trip the alarm.** An attacker who can break secp256k1 has no reason to claim a 192-bit bounty first. The Alarm only helps if *someone* able to break the smaller curves chooses to claim, for example a researcher or a well-funded lab. Bounties are small today. Anyone can raise them with `fund(tier)`, and a larger pool makes claiming more likely.
2. **Before the flip, ECDSA controls everything.** The owner key can call `resetBackupKey`, `setOwner` or uninstall the module. An attacker who recovers the ECDSA key before the flip can therefore replace the backup key. The defence is to flip early. Users who are worried can call `flip()` at any time, without waiting for the Alarm.
3. **Other paths into the account bypass the vault.** Other installed validators, executors, fallback handlers or (for Safe) owner signatures outside ERC-4337 all bypass the module. Quellkey only protects an account where it is the only way in. This is why Safe support is not just "install the module".
4. **One-time keys.** Signing two different messages with one key index leaks enough to forge. The app and signer never reuse an index, and the onchain index only moves forward. A user who restores a seed on two devices and signs on both, however, could still hurt themselves.
5. **ERC-1271 is disabled after the flip.** Off-chain signatures (permits, logins) stop working for flipped accounts.
6. **No bundler is assumed on this chain.** The rescue path submits `EntryPoint.handleOps` directly from any wallet that pays the gas. That wallet does not need to be quantum-safe, because it only pays for gas.
7. **Tested accounts:**
   - Tested: the ERC-7579 reference account and ZeroDev Kernel v3.0 and v3.1, on Robinhood testnet against the real EntryPoint.
   - Not yet tested onchain: Nexus and Safe7579.

## Open questions

- Is a tiered discrete-log bounty a reasonable public trigger, and what threshold would you pick? Should the threshold be per account instead of global?
- Is there a better way to make the trigger harder to "skip" (limitation 1), for example a bounty on a curve with the same structure as secp256k1 but a smaller order?
- Should the next-key commitment use a separate domain tag rather than `keccak256(userOpHash ‖ nextPkHash)`?
- Would a shared, chain-agnostic Registry of PQ key hashes be useful to other wallet teams? Our Registry is append-only and closes for writes once the Alarm trips.

## Links

- Source (MIT): https://github.com/bilalanakbaiky-rgb/quellkey
- Internal security review: `contracts/SECURITY-REVIEW.md`
- Benchmarks: https://quellkey.xyz/benchmarks
- Live onchain checks in your browser: https://quellkey.xyz/proof
- Mainnet: Alarm `0xe905FDc191f36bDc9839192497205662D5ae0485`, Registry `0x43bDcF1DEa3A820caC06473CD4cEa21A3588D4b3`, VaultValidator `0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d` (Robinhood Chain, 4663)

*Not externally audited. Treat v1 as experimental and only commit what you can afford to get wrong.*
