// Fill the addresses from chain/deployments/<chainId>.json after deploy. While they are null the site shows "pre-launch".
export const NETWORKS = {
  4663: {
    name: "Robinhood Chain",
    rpc: "https://rpc.mainnet.chain.robinhood.com",
    rpcProxy: "/rpc/mainnet", // same-origin relay (worker/rpc.js) for ISPs that block the RPC host
    explorer: "https://robinhoodchain.blockscout.com",
    contracts: {
      alarm: "0xe905FDc191f36bDc9839192497205662D5ae0485",
      registry: "0x43bDcF1DEa3A820caC06473CD4cEa21A3588D4b3",
      vault: "0xB40Edaad27E3b0CF5a713671003CA37AB417CA1d",
    },
    deployBlock: 131539767, // deployed 2026-12-06
  },
  46630: {
    name: "Robinhood Chain Testnet",
    rpc: "https://rpc.testnet.chain.robinhood.com",
    rpcProxy: "/rpc/testnet",
    explorer: "https://explorer.testnet.chain.robinhood.com",
    contracts: {
      alarm: "0xfa7086233015C6Fa3E73D074dc62B85af28aEee3",
      registry: "0x49902BD1c49CeEaB88D8231cF762d711de5018ac",
      vault: "0xab75827a73a333A250A4bb70b32f6070B6B157f5",
    },
    deployBlock: 161722629, // deployed 2026-12-06
  },
  31337: {
    name: "Local",
    rpc: "http://127.0.0.1:8565",
    explorer: "",
    contracts: { alarm: null, registry: null, vault: null },
  },
};

// Which network the site reads. Override for testing with ?chain=46630 or ?chain=31337.
const q = new URLSearchParams(location.search).get("chain");
export const CHAIN_ID = q && NETWORKS[q] ? Number(q) : 4663;
export const NET = NETWORKS[CHAIN_ID];

// Local dev: pick up addresses from the Hardhat deploy output when the preview server serves ../chain.
if (CHAIN_ID === 31337) {
  try {
    const d = await (await fetch("../chain/deployments/31337.json", { cache: "no-store" })).json();
    NET.contracts = { alarm: d.contracts.Alarm.address, registry: d.contracts.Registry.address, vault: d.contracts.VaultValidator.address };
    NET.deployBlock = d.startBlock;
  } catch { /* not deployed locally */ }
}
export const NO_GUARDIAN = "0x000000000000000000000000000000000000dead"; // Alarm deployed without a guardian
export const DEPLOYED = !!(NET.contracts.alarm && NET.contracts.registry && NET.contracts.vault);

// Token shown in the hero CA box. Set `ca` to the contract address once $QUELL is live; null shows "Coming soon".
// A static `ca` here wins; otherwise the site reads it from Supabase (table site_config, key token_ca).
export const TOKEN = { ticker: "$QUELL", ca: "0x36ed082344579330Da4E4Ee6218257Cb3F782f74" };

// Supabase project that holds site_config (see supabase/site_config.sql). Both values are public by design:
// the anon / publishable key can only read what Row Level Security allows. Leave url empty to turn this off.
export const SUPABASE = { url: "https://qmtrtsffdnemppibwqsf.supabase.co", key: "sb_publishable_E11R57VmF7wzrozw3LD0Fg_HK5tTwh3" };
