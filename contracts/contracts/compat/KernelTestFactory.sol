// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LibClone} from "solady/src/utils/LibClone.sol";

/// @notice TEST ONLY. Same logic as ZeroDev's KernelFactory (ERC-1967 proxy at keccak(data, salt), then
/// call initialize data on it), used to create accounts on the real Kernel v3.1 implementation where the
/// official v3.1 factory is not deployed.
contract KernelTestFactory {
    address public immutable implementation;

    error InitializeError();

    constructor(address impl) {
        implementation = impl;
    }

    function createAccount(bytes calldata data, bytes32 salt) external payable returns (address) {
        bytes32 actualSalt = keccak256(abi.encodePacked(data, salt));
        (bool alreadyDeployed, address account) = LibClone.createDeterministicERC1967(msg.value, implementation, actualSalt);
        if (!alreadyDeployed) {
            (bool success,) = account.call(data);
            if (!success) revert InitializeError();
        }
        return account;
    }

    function getAddress(bytes calldata data, bytes32 salt) external view returns (address) {
        bytes32 actualSalt = keccak256(abi.encodePacked(data, salt));
        return LibClone.predictDeterministicAddressERC1967(implementation, actualSalt, address(this));
    }
}
