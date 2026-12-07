# Quellkey — mainnet checklist

Contracts: `Alarm`, `Registry`, `VaultValidator` (plus libraries `WOTSPlus`, `ShortWeierstrass`).
Chain: Robinhood Chain mainnet 4663. EntryPoint v0.7 `0x0000000071727De22E5E9d8BAf0edAc6f37da032` (checked 2026-12-06: deployed on 4663 and 46630).
**Status: unaudited.** The site must say so until an audit is published.

## What is ready (done and tested locally)

- 35 tests pass (`npm test`):
  - `postcurve.test.js`: JS ↔ Solidity WOTS agreement, the curve math, Alarm derivation proofs, commit-reveal, the guardian trip, Registry rules, every Vault mode, rotation and replay.
  - `compat.test.js`: the real EntryPoint v0.7 and the ERC-7579 reference account through `handleOps`. Covers counterfactual deploy, setting the key in the first op, ECDSA, trip, flip, WOTS ops and replay. Also traces `simulateValidation` against the ERC-7562 rules.
  - `fuzz.test.js`: randomised WOTS, input handling, the curves and the Alarm. Run deeper with `$env:FUZZ_RUNS="500"`.
- Internal security review: `SECURITY-REVIEW.md`. Three design issues were found and fixed before deploy: the Registry broke the bundler rules, keys were not bound to the chain, and the module could not be installed at account creation.
- Gas used:
  - WOTS verify ≈ 85–165k gas.
  - A full flipped userOp ≈ 250k gas.
  - Deploying an account and setting its key ≈ 430k gas.
- Local end-to-end run passed:
  1. `deploy:local`
  2. `smoke:local` installs on an account and trips the Alarm.
  3. `keeper:local` flips the account.
  4. `CHECK=1 smoke:local` validates a WOTS signature (result 0) and moves to key index 1.
- The site's rescue panel was tested locally against a flipped reference account. It sends ETH with a one-time key and runs a dry run with a throwaway key; a wrong account type is caught. It refuses a second, different signature for the same key index. To try it yourself:

  ```powershell
  npm run deploy:local; npx hardhat run scripts/local-aa.js --network local
  ```

  Then open `app.html?chain=31337#vault`.

## The steps you run

### 0. One time

```powershell
cd contracts
copy .env.example .env
```

### 1. Guardian: none (decided 2026-12-06)

Set `GUARDIAN=none` in `.env`. The Alarm then gets the burn address `0x…dEaD` as guardian, so nobody can trip it by hand and only a solved bounty raises the flag. The site and docs already say so. This is permanent for that deployment.

If a guardian is wanted later for a new deployment, `scripts/guardian-safe.js` creates a 3-of-5 Safe v1.4.1 (tested on testnet: create, approveHash, exec). See `GUARDIAN-INVITE.md`.

### 2. Alarm seed (chosen in public)

The seed fixes the 3 bounty points. Nobody, including us, should be able to choose it in advance. Recommended method:

1. Pick N: `node scripts/l1-seed.js plan 36` prints the current L1 block and a block about 36 hours ahead with its ETA.
2. Announce publicly: "the seed is keccak256 of the Ethereum L1 block hash at block N" (LAUNCH-KIT section 1).
3. After block N is finalized: `node scripts/l1-seed.js <N>` prints the hash, `ALARM_SEED=…` and the three points. Put the seed in `.env`.

Check the points:

```powershell
node scripts/alarm-points.js 0x<seed> --out deployments/alarm-points-mainnet.json
```

### 3. Testnet first (46630)

> **Done 2026-12-06.** Public testnet set: Alarm `0xfa7086233015C6Fa3E73D074dc62B85af28aEee3`, Registry `0x49902BD1c49CeEaB88D8231cF762d711de5018ac`, Vault `0xab75827a73a333A250A4bb70b32f6070B6B157f5` (verified, startBlock 161722629, filled into `site/js/config.js`). `scripts/testnet-e2e.js` then ran the whole life on testnet against the real EntryPoint v0.7 with the ERC-7579 reference account, on a separate contract set so the public alarm stays armed: deploy + set key, ECDSA op, trip, flip, ECDSA refused (AA24), WOTS ops at index 0 and 1, old index refused. Gas: deploy op 446,974 · ECDSA op 153,780 · WOTS op ~252k–262k. Results in `deployments/e2e-46630.json`.

> **Kernel done 2026-12-06.** `scripts/testnet-kernel.js` ran the same life on real ZeroDev **Kernel v3.0** (official factory on testnet) and **Kernel v3.1** (official implementation, test factory with the official factory logic), Quellkey as root validator. Everything passed; WOTS ops ~285k–294k gas. Finding: with Quellkey as root validator Kernel only accepts the ROOT nonce key (0); the VALIDATOR-type key fails with AA23. The rescue panel's "Kernel" option was fixed to use key 0 and its dry run was tested in the browser against the v3.1 account. Results in `deployments/kernel-46630.json`. Not tested: Nexus (not deployed on Robinhood testnet).

Fill in `TESTNET_RPC_URL`, `DEPLOYER_PRIVATE_KEY`, `GUARDIAN` (an EOA is fine on testnet) and `ALARM_SEED` (any value).

```powershell
npm run deploy:testnet
```

```powershell
npm run verify:testnet
```

```powershell
$env:DRY_RUN="1"; $env:ONCE="1"; npm run keeper:testnet
```

Then, on testnet, with the site at `?chain=46630`. Fill the 46630 addresses into `site/js/config.js` first.

1. Create a real **Kernel v3** or **Nexus** account through its own SDK or app. Install the vault, either with the key in the install data or with key 0 followed by `resetBackupKey`. Remove the other validators.
2. Trip the testnet alarm as the guardian, then run the keeper with `ONCE=1`.
3. In the app's Rescue panel, choose the matching account type and send a small amount. The dry run must pass before the real key signs.

The reference account and Kernel v3.0/v3.1 have passed this on testnet. Nexus remains untested onchain.

### 4. Mainnet

In `.env`:

- `MAINNET_DEPLOYER_PRIVATE_KEY` must be a fresh key, not the testnet key.
- `ENABLE_MAINNET=1`
- `CONFIRM_MAINNET=yes`
- `GUARDIAN=none`
- `ALARM_SEED` = the public seed
- `REVEAL_DELAY=20`
- `FUND_TIER0/1/2`: the bounty amounts, if you want them funded at launch. They can also be funded later via `fund(tier)`.

```powershell
npm run deploy:mainnet
```

```powershell
npm run verify:mainnet
```

The result is `deployments/4663.json`. Its addresses go into the site config (`site/js/config.js`).

### 5. Keeper (keep it running)

```powershell
powershell -ExecutionPolicy Bypass -File scripts
un-keeper.ps1 -Network mainnet
```

- The script restarts the keeper if it ever stops.
- The keeper only needs a little ETH for gas. `MIN_BALANCE` sets the warning level.
- Optional Telegram alerts: set `TG_BOT_TOKEN` and `TG_CHAT_ID` in `.env`. You get alerts on start, trip, each flip batch, errors, low balance, and a daily heartbeat.
- State is stored in `deployments/keeper-4663.json` and the log in `deployments/keeper-4663.log`.
- `flipForMany` is permissionless after a trip, so anyone can run a backup keeper.

### 6. After deploy

- Clear `MAINNET_DEPLOYER_PRIVATE_KEY` and set `ENABLE_MAINNET=0` again in `.env`.
- Fill `alarm`, `registry`, `vault` and `deployBlock` (= `startBlock`) for 4663 into `site/js/config.js`, then rebuild and upload the site.
- Publish the 3 addresses, and the seed together with how it was made. The texts are in `LAUNCH-KIT.md`.

## Before launch: still open (not my decision / outside code)

- **Audit.** These contracts hold a bounty and decide whether a wallet can still be accessed. At minimum get an external review of `WOTSPlus.recoverPkHash` (assembly), `ShortWeierstrass`, and `VaultValidator.validateUserOp`.
- **Real wallets on testnet.** The ERC-7579 reference account passed the full life on testnet against the real EntryPoint (step 3). Kernel v3.0 and v3.1 passed too. Only Nexus is untested.
  - Safe accounts are deliberately unsupported: Safe owners can bypass modules.
- **Brand.** Quellkey / $QUELL (chosen 2026-12-06). Secure quellkey.xyz and @quellkey on X on the same day.
- **Seed backup UX.** If the WOTS seed is lost after the flip, the account is dead. The site must enforce backup verification.
