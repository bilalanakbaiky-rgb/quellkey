Test-only code for `test/compat.test.js`.

- `erc7579/`: the ERC-7579 reference account (MSAAdvanced, MSAFactory, Bootstrap), copied from the npm package
  `erc7579-implementation@0.3.1` (MIT). Only import paths were changed to this project's node_modules.
- `Imports.sol`: pulls in the real ERC-4337 v0.7 EntryPoint (`@account-abstraction/contracts@0.7.0`).

`scripts/deploy.js` never deploys anything from this folder.
