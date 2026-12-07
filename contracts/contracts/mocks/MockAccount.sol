// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IValidator, PackedUserOperation} from "../interfaces/IQuellkey.sol";

/// @dev Minimal ERC-7579-style account for tests: one validator slot, executes calls from itself.
/// Marks the module installed BEFORE calling onInstall, like the reference implementation.
contract MockAccount {
    mapping(address => bool) public installed;

    function installModule(uint256 moduleTypeId, address module, bytes calldata initData) external {
        require(moduleTypeId == 1, "type");
        installed[module] = true;
        IValidator(module).onInstall(initData);
    }

    function uninstallModule(uint256, address module, bytes calldata deInitData) external {
        installed[module] = false;
        IValidator(module).onUninstall(deInitData);
    }

    function isModuleInstalled(uint256 moduleTypeId, address module, bytes calldata) external view returns (bool) {
        return moduleTypeId == 1 && installed[module];
    }

    /// @dev Stand-in for EntryPoint → account → validator.validateUserOp.
    function validate(address module, PackedUserOperation calldata op, bytes32 opHash) external returns (uint256) {
        return IValidator(module).validateUserOp(op, opHash);
    }

    function exec(address to, bytes calldata data) external returns (bytes memory) {
        (bool ok, bytes memory ret) = to.call(data);
        if (!ok) assembly ("memory-safe") { revert(add(ret, 32), mload(ret)) }
        return ret;
    }

    function isValidSig(address module, bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        return IValidator(module).isValidSignatureWithSender(address(0), hash, sig);
    }
}

/// @dev Exposes WOTSPlus for vector tests.
import {WOTSPlus} from "../lib/WOTSPlus.sol";

contract WOTSHarness {
    function recover(bytes32 t, bytes32 message, bytes calldata sig) external pure returns (bytes32) {
        return WOTSPlus.recoverPkHash(t, message, sig);
    }

    function verifyGas(bytes32 t, bytes32 message, bytes calldata sig, bytes32 pk) external view returns (bool ok, uint256 used) {
        uint256 g = gasleft();
        ok = WOTSPlus.verify(t, message, sig, pk);
        used = g - gasleft();
    }

    function digits(bytes32 m) external pure returns (uint8[67] memory) {
        return WOTSPlus.digits(m);
    }

    function tweak(uint256 c, address v, address a, uint256 i) external pure returns (bytes32) {
        return WOTSPlus.tweak(c, v, a, i);
    }
}

/// @dev Exposes the curve math.
import {ShortWeierstrass} from "../lib/ShortWeierstrass.sol";

contract CurveHarness {
    function mulG(uint256 p, uint256 a, uint256 b, uint256 gx, uint256 gy, uint256 n, uint256 k)
        external
        view
        returns (uint256 x, uint256 y, bool inf)
    {
        ShortWeierstrass.Curve memory c = ShortWeierstrass.Curve(p, a, b, gx, gy, n);
        return ShortWeierstrass.mulG(c, k);
    }
}
