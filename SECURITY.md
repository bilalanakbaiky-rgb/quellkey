# Security policy

Quellkey v1 is **not externally audited**. The internal review is in [contracts/SECURITY-REVIEW.md](contracts/SECURITY-REVIEW.md) and the public summary at https://quellkey.xyz/security.

## Reporting a vulnerability

Please report privately, not in a public issue:

1. **GitHub private vulnerability reporting** on this repository (Security tab → "Report a vulnerability"), or
2. a DM to [@Quellkey](https://x.com/Quellkey) on X saying you have a security report (no details in the first message; we will move to a private channel).

Include the contract or file, what an attacker can do, and steps or a test that shows it. We aim to answer within 72 hours.

The contracts are immutable: there is no admin, upgrade or pause, so a bug cannot be patched in place. What we can do is publish the issue, warn users on the site and our channels, and ship a fixed deployment users can move to. Please give us reasonable time to do that before going public.

## In scope

- `contracts/contracts/Alarm.sol`, `Registry.sol`, `VaultValidator.sol`, `lib/WOTSPlus.sol`, `lib/ShortWeierstrass.sol`
- `signer/` and `site/js/wots.js` (key derivation, signing, one-time key reuse)
- `site/js/app.js` flows that build or sign transactions

Out of scope: test-only code in `contracts/contracts/compat/` and `contracts/contracts/mocks/`, and the documented design limits listed on https://quellkey.xyz/security (other validators or Safe owners bypassing the vault, ERC-1271 being off after the flip, a quiet break with no bounty claim).

## Safety reminders

The team never DMs first and will never ask for a seed or a private key. The only $QUELL contract address is the one shown on quellkey.xyz and pinned by @Quellkey.
