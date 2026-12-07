// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title WOTSPlus
/// @notice Winternitz one-time signature (w = 16) built only on keccak256.
///
/// Parameters: n = 32 bytes, 64 message chains (one per hex digit of a 32-byte digest)
/// + 3 checksum chains = 67 chains, 15 steps per chain. Signature = 67 × 32 = 2,144 bytes.
///
///   T        = keccak256(uint256 chainId ‖ address verifier ‖ address account ‖ uint256 keyIndex)   tweak
///   sk[i]    = keccak256(seed ‖ T ‖ uint8 i)                        secret start of chain i
///   F(i,j,v) = keccak256(T ‖ uint8 i ‖ uint8 j ‖ v)                 step j of chain i
///   pk[i]    = F applied 15 times to sk[i], j = 0 .. 14
///   pkHash   = keccak256(pk[0] ‖ … ‖ pk[66])
///
/// Signing digit d of chain i reveals F^d(sk[i]); the verifier finishes the chain (steps d .. 14).
/// The checksum (sum of 15 - d over the 64 message digits, ≤ 960) stops anyone from
/// pushing a digit up by hashing a revealed value forward.
library WOTSPlus {
    uint256 internal constant CHAINS = 67;
    uint256 internal constant MSG_CHAINS = 64;
    uint256 internal constant STEPS = 15; // w - 1
    uint256 internal constant SIG_LEN = 2144; // 67 * 32

    /// @notice The 67 base-16 digits of `message`, checksum included (most significant first).
    function digits(bytes32 message) internal pure returns (uint8[67] memory d) {
        uint256 m = uint256(message);
        uint256 checksum = 0;
        for (uint256 i = 0; i < MSG_CHAINS; i++) {
            uint8 v = uint8((m >> (252 - 4 * i)) & 0xf);
            d[i] = v;
            checksum += STEPS - v;
        }
        // 3 hex digits, most significant first (checksum ≤ 960 < 16^3)
        d[64] = uint8((checksum >> 8) & 0xf);
        d[65] = uint8((checksum >> 4) & 0xf);
        d[66] = uint8(checksum & 0xf);
    }

    /// @notice Binds a one-time key to one chain, one verifier contract, one account and one index, so the same
    /// seed used for the same account address on another chain (or with another verifier) yields unrelated keys.
    function tweak(uint256 chainId, address verifier, address account, uint256 keyIndex) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(chainId, verifier, account, keyIndex));
    }

    /// @notice The public key hash a signature implies for (tweak, message).
    /// @dev `sig` must be exactly 2,144 bytes; callers check the length.
    function recoverPkHash(bytes32 t, bytes32 message, bytes calldata sig) internal pure returns (bytes32 pkHash) {
        uint8[67] memory d = digits(message);
        assembly ("memory-safe") {
            // scratch layout for F: [T (32)] [i (1)] [j (1)] [v (32)] = 66 bytes
            let buf := mload(0x40)
            let out := add(buf, 0x60) // 67 * 32 bytes of finished chain values
            mstore(buf, t)
            for { let i := 0 } lt(i, 67) { i := add(i, 1) } {
                let v := calldataload(add(sig.offset, mul(i, 32)))
                let dj := mload(add(d, mul(i, 32)))
                mstore8(add(buf, 32), i)
                for { let j := dj } lt(j, 15) { j := add(j, 1) } {
                    mstore8(add(buf, 33), j)
                    mstore(add(buf, 34), v)
                    v := keccak256(buf, 66)
                }
                mstore(add(out, mul(i, 32)), v)
            }
            pkHash := keccak256(out, 2144)
            // memory past the free pointer was only scratch; leave the pointer unchanged
        }
    }

    function verify(bytes32 t, bytes32 message, bytes calldata sig, bytes32 pkHash) internal pure returns (bool) {
        if (sig.length != SIG_LEN) return false;
        return recoverPkHash(t, message, sig) == pkHash;
    }
}
