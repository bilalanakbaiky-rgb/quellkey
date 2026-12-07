# Quellkey keeper

Watches the Quellkey Alarm on Robinhood Chain. When it trips, it calls `VaultValidator.flipForMany` for every account that installed the vault, in batches, so their old ECDSA keys stop working as fast as possible.

**Anyone can run this, and more is better.** `flipForMany` is permissionless once the alarm has tripped, accounts that are already flipped are skipped (no revert), and the keeper wallet only pays gas. Nobody needs the Quellkey team to be online on Q-Day.

## Run it

```bash
npm install
cp .env.example .env     # set KEEPER_PRIVATE_KEY: a fresh wallet with a little ETH, nothing else on it
npm run dry              # one indexing pass, sends nothing
node keeper.js           # runs until stopped
```

With Docker:

```bash
docker build -t quellkey-keeper .
docker run -d --restart unless-stopped --env-file .env -v quellkey-keeper:/data quellkey-keeper
```

## What it does

1. Indexes `Installed`, `BackupReset`, `Uninstalled` and `Flipped` events from the VaultValidator since its deployment block (state is saved, so restarts resume).
2. Polls `Alarm.tripped()` every `POLL_MS` (default 60 s).
3. After a trip, re-checks every candidate with `accountData` (installed, not flipped, has a backup key) and flips them with `flipForMany` in batches of `BATCH` (default 70, about 10k gas per account; see https://quellkey.xyz/benchmarks).

## Settings (.env)

| Variable | Default | Meaning |
|---|---|---|
| `KEEPER_PRIVATE_KEY` | none | Wallet that pays gas. Use a fresh one. Not needed with `DRY_RUN=1`. |
| `CHAIN_ID` | `4663` | `4663` mainnet or `46630` testnet (addresses built in) |
| `RPC_URL` | public RPC | Your own RPC endpoint |
| `ALARM_ADDRESS`, `VAULT_ADDRESS`, `START_BLOCK` | built in | Override for another deployment |
| `POLL_MS` | `60000` | Poll interval while waiting |
| `BATCH` | `70` | Accounts per `flipForMany` |
| `LOG_CHUNK` | `20000` | Blocks per `eth_getLogs` call |
| `MIN_BALANCE` | `0.005` | Warn below this many ETH |
| `DRY_RUN`, `ONCE` | `0` | Send nothing / one pass then exit |
| `STATE_FILE` | `state-<chainId>.json` | Where the index is saved |
| `TG_BOT_TOKEN`, `TG_CHAT_ID` | none | Optional Telegram alerts |

## Notes

- Between the trip and the flip, an account still accepts its ECDSA key. That window is why fast, independent keepers matter.
- Account owners never need a keeper: they can call `flip()` on their own account at any time.
- Unaudited, MIT licensed. Report problems privately: see [SECURITY.md](../SECURITY.md).

## Test it locally

From `contracts/` (after `npm ci`), with a local node running (`npx hardhat node --port 8565`):

```bash
STEP=setup npx hardhat run scripts/keeper-e2e.js --network local   # prints ALARM_ADDRESS / VAULT_ADDRESS / START_BLOCK
# in keeper/: CHAIN_ID=31337 RPC_URL=http://127.0.0.1:8565 plus those three, ONCE=1 node keeper.js
STEP=trip  npx hardhat run scripts/keeper-e2e.js --network local
# run the keeper again (use one of Hardhat's public test keys as KEEPER_PRIVATE_KEY)
STEP=check npx hardhat run scripts/keeper-e2e.js --network local   # expects 4 flipped, the keyless account not
```
