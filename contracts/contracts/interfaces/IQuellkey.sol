// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IAlarm {
    function tripped() external view returns (bool);
    function trippedAtBlock() external view returns (uint256);
}

interface IRegistry {
    function commitFor(address account, bytes32 pqKeyHash) external;
}

/// @dev ERC-7579 account surface the Registry needs.
interface IERC7579AccountView {
    function isModuleInstalled(uint256 moduleTypeId, address module, bytes calldata additionalContext) external view returns (bool);
}

/// @dev ERC-4337 v0.7 packed user operation.
struct PackedUserOperation {
    address sender;
    uint256 nonce;
    bytes initCode;
    bytes callData;
    bytes32 accountGasLimits;
    uint256 preVerificationGas;
    bytes32 gasFees;
    bytes paymasterAndData;
    bytes signature;
}

/// @dev ERC-7579 validator module interface.
interface IValidator {
    function onInstall(bytes calldata data) external;
    function onUninstall(bytes calldata data) external;
    function isModuleType(uint256 moduleTypeId) external view returns (bool);
    function isInitialized(address smartAccount) external view returns (bool);
    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash) external returns (uint256);
    function isValidSignatureWithSender(address sender, bytes32 hash, bytes calldata data) external view returns (bytes4);
}
