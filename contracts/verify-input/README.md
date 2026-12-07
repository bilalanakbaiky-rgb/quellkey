# Verify the mainnet contracts (Blockscout)

**Done 2026-12-06 via Sourcify:** `node scripts/sourcify-verify.js` (chain 4663). Blockscout shows Alarm and Registry as exact match, VaultValidator as partial match (same runtime code, only the metadata hash differs). Use the script again for any new deployment; the manual steps below are the fallback.


`npm run verify:mainnet` is blocked: robinhoodchain.blockscout.com answers scripts with a Cloudflare challenge (403).
A normal browser gets through. Do this once per contract, about 2 minutes each.

| Contract | Address | File |
|---|---|---|
| Alarm | `0xe905FDc191f36bDc9839192497205662D5ae0485` | `Alarm.json` |
| Registry | `0x43bDcF1DEa3A820caC06473CD4cEa21A3588D4b3` | `Registry.json` |
| VaultValidator | `0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d` | `VaultValidator.json` |

1. Open `https://robinhoodchain.blockscout.com/address/<address>`, tab **Contract**, then **Verify & publish**.
2. Verification method: **Solidity (Standard JSON input)**.
3. Compiler: **v0.8.24+commit.e11b9ed9**.
4. Upload the JSON file from this folder.
5. Contract name if asked: `Alarm`, `Registry` or `VaultValidator`. Leave constructor arguments on auto-detect.
6. Submit. The page should show a green "Verified" badge after a minute.

Or retry the script later; the challenge is sometimes lifted:

```powershell
$env:ENABLE_MAINNET="1"; npm run verify:mainnet
```
