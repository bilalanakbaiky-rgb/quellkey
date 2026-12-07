import { ethers } from "https://cdn.jsdelivr.net/npm/ethers@6.13.4/dist/ethers.min.js";
import { NET, CHAIN_ID, DEPLOYED } from "./config.js";

export { ethers };
export const ABI = {
  alarm: [
    "function tripped() view returns (bool)",
    "function trippedAtBlock() view returns (uint256)",
    "function thresholdTier() view returns (uint8)",
    "function revealDelay() view returns (uint64)",
    "function guardian() view returns (address)",
    "function guardianUsed() view returns (bool)",
    "function seed() view returns (bytes32)",
    "function totalBounty() view returns (uint256)",
    "function getTier(uint8) view returns (tuple(uint256 qx,uint256 qy,uint256 bounty,uint32 counter,bool broken))",
    "function tierInfo(uint8) view returns (string name,uint16 bits)",
    "function claimHash(uint256 k,address claimer,bytes32 salt) pure returns (bytes32)",
    "function commitBlock(bytes32) view returns (uint256)",
    "function fund(uint8 tier) payable",
    "function commitClaim(bytes32 h)",
    "function revealClaim(uint8 tier,uint256 k,bytes32 salt)",
  ],
  registry: [
    "function commitmentOf(address) view returns (bytes32 pqKeyHash,uint256 count)",
    "function recordOf(address) view returns (tuple(bytes32 latest,bytes32 first,uint64 count))",
    "function commit(bytes32 pqKeyHash)",
    "function rotate(bytes32 newHash)",
    "event Committed(address indexed account,bytes32 indexed pqKeyHash,uint256 index,address committer)",
  ],
  vault: [
    "function accountData(address) view returns (tuple(address owner,bool installed,bool flipped,uint64 keyIndex,bytes32 pqKeyHash))",
    "function flip()",
    "function flipFor(address)",
    "function flipForMany(address[])",
    "function resetBackupKey(bytes32)",
    "function keyIndexOf(address) view returns (uint64)",
  ],
  // ERC-4337 v0.7 EntryPoint (same address on every chain)
  entryPoint: [
    "function getNonce(address sender,uint192 key) view returns (uint256)",
    "function balanceOf(address) view returns (uint256)",
    "function getUserOpHash(tuple(address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,bytes signature) userOp) view returns (bytes32)",
    "function handleOps(tuple(address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,bytes signature)[] ops,address beneficiary)",
    "event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)",
    "error FailedOp(uint256 opIndex,string reason)",
    "error FailedOpWithRevert(uint256 opIndex,string reason,bytes inner)",
  ],
};
export const ENTRYPOINT = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";

// Public RPC first; if it does not answer (some ISPs block the hostname), fall back to the site's own relay.
async function pickRpc() {
  const urls = [NET.rpc];
  if (NET.rpcProxy && /^https?:$/.test(location.protocol)) urls.push(new URL(NET.rpcProxy, location.origin).href);
  for (const u of urls) {
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 3500);
      const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}', signal: ctl.signal });
      clearTimeout(t);
      if (r.ok && (await r.json()).result) return u;
    } catch { /* try the next one */ }
  }
  return NET.rpc;
}
export const RPC_URL = await pickRpc();
export const provider = new ethers.JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true });
export const read = DEPLOYED
  ? {
      alarm: new ethers.Contract(NET.contracts.alarm, ABI.alarm, provider),
      registry: new ethers.Contract(NET.contracts.registry, ABI.registry, provider),
      vault: new ethers.Contract(NET.contracts.vault, ABI.vault, provider),
    }
  : null;
export const entryPoint = new ethers.Contract(ENTRYPOINT, ABI.entryPoint, provider);

export const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");
export const link = (kind, v) => (NET.explorer ? `${NET.explorer}/${kind}/${v}` : "#");
export const eth = (wei, d = 3) => Number(ethers.formatEther(wei)).toLocaleString("en-US", { maximumFractionDigits: d });

/** Connect an injected wallet and switch it to the site's chain. */
export async function connect() {
  if (!window.ethereum) throw new Error("No browser wallet found.");
  const bp = new ethers.BrowserProvider(window.ethereum);
  await bp.send("eth_requestAccounts", []);
  const hex = "0x" + CHAIN_ID.toString(16);
  try {
    await bp.send("wallet_switchEthereumChain", [{ chainId: hex }]);
  } catch (e) {
    if (e?.error?.code === 4902 || e?.code === 4902) {
      await bp.send("wallet_addEthereumChain", [{ chainId: hex, chainName: NET.name, rpcUrls: [NET.rpc], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, blockExplorerUrls: NET.explorer ? [NET.explorer] : [] }]);
    } else throw e;
  }
  const signer = await new ethers.BrowserProvider(window.ethereum).getSigner();
  return {
    signer,
    address: await signer.getAddress(),
    alarm: new ethers.Contract(NET.contracts.alarm, ABI.alarm, signer),
    registry: new ethers.Contract(NET.contracts.registry, ABI.registry, signer),
    vault: new ethers.Contract(NET.contracts.vault, ABI.vault, signer),
    entryPoint: new ethers.Contract(ENTRYPOINT, ABI.entryPoint, signer),
  };
}

/**
 * All logs of `address` since `fromBlock` (optionally filtered by topic0 / topic1).
 * Reads the explorer's Blockscout API first (no block-range cap, CORS-enabled), then falls back to the RPC,
 * because RPC providers often cap eth_getLogs ranges. Returns ethers-like logs, oldest first.
 */
export async function logsSince(address, fromBlock = 0, topic0 = null, topic1 = null) {
  if (NET.explorer) {
    try {
      const out = [];
      for (let page = 1; page <= 50; page++) {
        const q = new URLSearchParams({ module: "logs", action: "getLogs", address, fromBlock: String(fromBlock), toBlock: "latest", page: String(page), offset: "1000" });
        if (topic0) q.set("topic0", topic0);
        if (topic1) { q.set("topic1", topic1); q.set("topic0_1_opr", "and"); }
        const r = await fetch(`${NET.explorer}/api?${q}`, { cache: "no-store" });
        if (!r.ok) throw new Error("explorer " + r.status);
        const j = await r.json();
        const rows = Array.isArray(j.result) ? j.result : [];
        if (j.status !== "1" && !/no (logs|records) found/i.test(j.message || "")) throw new Error(j.message || "explorer error");
        for (const l of rows) out.push({ address: l.address, topics: l.topics.filter(Boolean), data: l.data, blockNumber: Number(l.blockNumber), transactionHash: l.transactionHash, logIndex: Number(l.logIndex || 0), timeStamp: Number(l.timeStamp || 0) });
        if (rows.length < 1000) break;
      }
      return out.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
    } catch (e) { console.warn("explorer logs failed, using RPC:", e.message); }
  }
  const topics = topic0 ? [topic0, ...(topic1 ? [topic1] : [])] : [];
  return provider.getLogs({ address, topics, fromBlock });
}
