# Quellkey: internal security review (2026-12-06)

**This is a self-review, not an audit.** It was done by the people who wrote the code. Before mainnet, an external review is still needed (see the end of this file).

Scope: `Alarm.sol`, `Registry.sol`, `VaultValidator.sol`, `lib/WOTSPlus.sol`, `lib/ShortWeierstrass.sol`, and the JS signer in `lib/wots.js` and `site/js/wots.js`.

Methods:

- Line-by-line reading.
- Slither 0.11.6.
- Unit tests (`test/postcurve.test.js`).
- Randomised tests (`test/fuzz.test.js`).
- An end-to-end test against the real ERC-4337 v0.7 EntryPoint and the ERC-7579 reference account (`test/compat.test.js`). It runs a check of the ERC-7562 validation rules on opcode traces.

All tests pass: `npm test`. For a deeper fuzz run:

```powershell
$env:FUZZ_RUNS="500"; npx hardhat test test/fuzz.test.js
```

## Findings

### F1 · High · fixed: Registry broke the ERC-4337 validation rules

When the module is installed in an account's `initCode`, `onInstall` runs in the validation phase. It called `Registry.commitFor`, which did two things that ERC-7562 forbids in that phase:

- It used `TIMESTAMP` and `NUMBER`.
- It pushed to a dynamic array. Array elements live at `keccak(keccak(account‖slot))+i`, which is not storage associated with the account.

Bundlers would have rejected every such deploy.

**Fix:** the Registry now keeps only `first`, `latest` and `count` in one struct at `keccak(account‖0)+0..2`, and uses none of the banned opcodes. The commit time comes from the block of the `Committed` log. The full history is the list of those logs.

**Verified by:** `compat.test.js › ERC-7562 validation rules`, which traces `simulateValidation` and checks two things:

- No banned opcode appears outside the EntryPoint.
- Every storage access in the Registry and the Vault falls on the account's associated slots, and the Alarm is only read.

### F2 · High · fixed: a one-time key was not bound to the chain

The WOTS tweak was `keccak(account ‖ keyIndex)`. Smart accounts often have the same address on many chains (CREATE2). A user who backed up the same seed on two chains would have signed with the same one-time key twice: once on each chain, for different messages. With two signatures for one key, an attacker can forge a third.

**Fix:** tweak = `keccak(chainId ‖ verifier ‖ account ‖ keyIndex)`. The verifier is the VaultValidator address, so a new deployment also gets new keys.

**Verified by:** a unit test showing that the same seed gives unrelated keys in another domain, and a test showing that a signature made for another chain is rejected.

### F3 · Medium · fixed: the module could not be installed when an account is created

Account factories (the reference factory, Kernel, Nexus) derive the account address from the init data. The backup key depends on that address, so install data that contains the key is circular.

**Fix:** `onInstall` accepts `pqKeyHash = 0`, meaning "set the key later". `resetBackupKey` sets it; the usual pattern is in the first userOp, batched with the deploy.

An account without a key is **never flipped**:

- `flipFor` reverts with `NoBackupKey`.
- `flipForMany` skips the account.

Flipping it would lock it for good. Once the Alarm has tripped, a key can no longer be added, because the Registry is closed.

**Verified by:** `compat.test.js` (counterfactual deploy, then setting the key in the first op) and the "never flipped" test.

### F4 · High · design limit, documented: other ways into the account bypass Quellkey

The module protects only the transactions it validates. A quantum attacker can still get in through any of these:

- another validator (for example the default ECDSA validator of Kernel or Nexus),
- an executor module with its own authorisation,
- for **Safe**: the Safe owners signing `execTransaction` directly. This does not go through ERC-4337 at all.

A module cannot close these paths itself.

**What users must do:**

- After installing Quellkey, make it the only validator and remove the others.
- Do not use Quellkey as protection on a Safe whose owners are ECDSA keys.

The app and the docs say this explicitly.

### F5 · Medium · handled in the app: never sign two different messages with one key index

WOTS is one-time. Suppose a user signs op A at index *i*, A is dropped, and they then sign a different op B at the same index. Anyone who saw both signatures can forge a third.

**Fix in the rescue tool (`app.html`):**

- The tool saves the op hash it signed for each `(account, index)` in the browser.
- It refuses to sign a different hash at that index unless the user explicitly confirms. The confirmation warns that the earlier signature must never have left the device.

### F6 · Info: ERC-1271 is off after the flip

A view call cannot use a one-time signature safely, so off-chain signatures stop working once the account flips. This affects Permit2, off-chain orders and sign-in.

This is documented in `docs.html`.

### F7 · Info: gas

Measured on the real EntryPoint:

| What | Gas |
| --- | --- |
| WOTS verification, typical | about 85–100k |
| WOTS verification, worst case (all-zero digits) | about 165k |
| A full flipped userOp | about 240–250k actualGasUsed |
| Deploy plus setting the backup key | about 430k |

The signature is 2,176 bytes, which also raises the calldata and L1 data cost.

**Recommendation:** `verificationGasLimit` ≥ 350k for flipped accounts. The rescue tool uses 400k.

### F8 · Info: Slither results, all reviewed and benign

| Result | Why it is benign |
| --- | --- |
| Uninitialised `checksum` | Now written out as `= 0` explicitly. |
| `tryRecover` error value ignored | A failed recovery returns address 0, which is rejected. |
| No zero-address check in `commitFor` | A call to address 0 returns empty data, so it reverts with `NotInstalledValidator`. |
| Event emitted after the external `commitFor` call | The Registry is a fixed contract that the Vault trusts. |

### F9 · Info: Alarm

- **Front-running:** commit-reveal binds the claimer's address into the commitment. A copied reveal fails with `NoCommit`. The reveal delay is counted in L1 blocks, so even the sequencer cannot learn `k` before the commitment is locked.
- **Reentrancy:** the payout happens after the state change.
- **Refused payout:** a claimer contract that refuses the ETH makes the whole reveal revert, and the tier stays unbroken (tested).
- **Planted points:** the constructor re-checks how every point was derived, including the non-residue proofs, so the deployer cannot plant a point whose key it knows (tested).

### F10 · Info: before the flip, the ECDSA owner controls everything

Before the flip, the ECDSA owner can do everything the account can, including `setOwner`, `resetBackupKey` and uninstalling the module. That is the whole premise: the Alarm (or the guardian) must trip before secp256k1 falls.

Mainnet is deployed with no guardian (the burn address `0x…dEaD`), so nobody can raise the flag by hand. The cost: a quiet break of the curves with no bounty claimed would not trip the alarm early.

### F11 · Info: ECDSA malleability

A malleated signature (high s) is rejected, because OpenZeppelin's ECDSA checks for it (tested).

## Still open before mainnet

1. **External audit** of three things:
   - `WOTSPlus.recoverPkHash` (inline assembly),
   - `ShortWeierstrass`,
   - `VaultValidator.validateUserOp`.
2. **Real accounts on testnet:** install on Kernel v3, Nexus and Safe7579 (Safe only to confirm the F4 warning), through a real bundler. The reference ERC-7579 account passes everything locally and, on 2026-12-06, the full life on Robinhood testnet against the real EntryPoint (`scripts/testnet-e2e.js`). Kernel v3.0 and v3.1 also passed on testnet with Quellkey as root validator (`scripts/testnet-kernel.js`); there Kernel only accepts the root nonce key. Nexus and Safe7579 remain untested onchain.
3. **Bundler on Robinhood Chain.** None is assumed. The rescue tool submits `EntryPoint.handleOps` directly from any wallet that pays the gas; that wallet does not need to be quantum-safe. If a public bundler appears, it can be added as an option.
