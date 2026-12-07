// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Alarm} from "../Alarm.sol";

/// @dev TEST ONLY: skips the hash-to-curve check so tests can plant Q = k·G with a known k.
contract AlarmTestable is Alarm {
    constructor(bytes32 s, uint8 th, uint64 d, address g, uint256[3] memory qx, uint256[3] memory qy, uint32[3] memory c)
        Alarm(s, th, d, g, qx, qy, c)
    {}

    function _checkDerivation(uint8, uint256, uint256, uint32) internal view override {}
}

/// @dev TEST ONLY: a contract that refuses ETH, to check payout failure.
contract RejectEther {
    function call(address to, bytes calldata data) external returns (bytes memory) {
        (bool ok, bytes memory ret) = to.call(data);
        if (!ok) assembly ("memory-safe") { revert(add(ret, 32), mload(ret)) }
        return ret;
    }
}
