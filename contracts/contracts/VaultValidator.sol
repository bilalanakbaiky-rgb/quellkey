// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {IAlarm, IRegistry, IValidator, PackedUserOperation} from "./interfaces/IQuellkey.sol";
import {WOTSPlus} from "./lib/WOTSPlus.sol";

/// @title Quellkey VaultValidator
/// @notice ERC-7579 validator module (type 1). Before an account flips it checks the owner's ECDSA
/// signature; after the flip it accepts only one-time WOTS+ signatures, each naming its successor key.
/// One contract serves every account. Immutable: no owner, no admin, no upgrade.
///
/// After the flip, userOp.signature is exactly 2,176 bytes:
///   bytes 0 .. 31     nextPqKeyHash   hash of the key for keyIndex + 1
///   bytes 32 .. 2175  WOTS+ signature over keccak256(userOpHash ‖ nextPqKeyHash)
/// with tweak keccak256(uint256 chainid ‖ address(this) ‖ account ‖ uint256 keyIndex).
///
/// Validation reads and writes only this module's storage keyed by the account (ERC-7562 associated storage)
/// and never reads the Alarm: flipping is a separate transaction.
///
/// The backup key may be left empty at install (pqKeyHash = 0) and set later with `resetBackupKey`. Account
/// factories derive the account address from the init data, while the one-time key is bound to that address,
/// so a module installed in initCode usually cannot know its key yet. An account without a backup key keeps
/// working with ECDSA and is never flipped (flipping it would lock it for good).
contract VaultValidator is IValidator {
    uint256 internal constant MODULE_TYPE_VALIDATOR = 1;
    uint256 internal constant SIG_OK = 0;
    uint256 internal constant SIG_FAILED = 1;
    uint256 internal constant FLIPPED_SIG_LEN = 2176;
    bytes4 internal constant ERC1271_OK = 0x1626ba7e;
    bytes4 internal constant ERC1271_BAD = 0xffffffff;

    struct AccountData {
        address owner; // ECDSA signer before the flip
        bool installed;
        bool flipped;
        uint64 keyIndex; // index of the one-time key that must sign next
        bytes32 pqKeyHash; // hash of the current one-time public key
    }

    IAlarm public immutable alarm;
    IRegistry public immutable registry;
    mapping(address => AccountData) private _accounts;

    event Installed(address indexed account, address indexed owner, bytes32 indexed pqKeyHash);
    event Uninstalled(address indexed account);
    event BackupReset(address indexed account, bytes32 indexed pqKeyHash);
    event OwnerChanged(address indexed account, address indexed owner);
    event Flipped(address indexed account, address indexed by, uint256 blockNumber);
    event KeyRotated(address indexed account, uint64 newKeyIndex, bytes32 newPqKeyHash);

    error AlreadyInstalled();
    error NotInstalled();
    error ZeroAddress();
    error ZeroHash();
    error NotAuthorized();
    error AlarmNotTripped();
    error AlreadyFlipped();
    error NoBackupKey();

    constructor(IAlarm alarm_, IRegistry registry_) {
        alarm = alarm_;
        registry = registry_;
    }

    // ---------------------------------------------------------------- ERC-7579 lifecycle

    /// @param data abi.encode(address owner, bytes32 pqKeyHash) — the hash is for key index 0,
    /// or zero to set the backup key later with `resetBackupKey`.
    function onInstall(bytes calldata data) external override {
        AccountData storage a = _accounts[msg.sender];
        if (a.installed) revert AlreadyInstalled();
        (address owner, bytes32 pqKeyHash) = abi.decode(data, (address, bytes32));
        if (owner == address(0)) revert ZeroAddress();
        _accounts[msg.sender] = AccountData(owner, true, false, 0, pqKeyHash);
        // Record the backup in the Registry in the same transaction (reverts once the alarm has tripped).
        if (pqKeyHash != bytes32(0)) registry.commitFor(msg.sender, pqKeyHash);
        emit Installed(msg.sender, owner, pqKeyHash);
    }

    function onUninstall(bytes calldata) external override {
        if (!_accounts[msg.sender].installed) revert NotInstalled();
        delete _accounts[msg.sender];
        emit Uninstalled(msg.sender);
    }

    function isModuleType(uint256 moduleTypeId) external pure override returns (bool) {
        return moduleTypeId == MODULE_TYPE_VALIDATOR;
    }

    function isInitialized(address smartAccount) external view override returns (bool) {
        return _accounts[smartAccount].installed;
    }

    // ---------------------------------------------------------------- before the flip

    /// @notice Set the backup key, or replace it before the flip (e.g. the seed was lost). Called by the account
    /// itself. Starts again at key index 0 and appends the new hash to the Registry.
    function resetBackupKey(bytes32 newPqKeyHash) external {
        AccountData storage a = _accounts[msg.sender];
        if (!a.installed) revert NotInstalled();
        if (a.flipped) revert AlreadyFlipped();
        if (newPqKeyHash == bytes32(0)) revert ZeroHash();
        a.pqKeyHash = newPqKeyHash;
        a.keyIndex = 0;
        registry.commitFor(msg.sender, newPqKeyHash);
        emit BackupReset(msg.sender, newPqKeyHash);
    }

    /// @notice Change the pre-flip ECDSA owner. Called by the account itself.
    function setOwner(address newOwner) external {
        AccountData storage a = _accounts[msg.sender];
        if (!a.installed) revert NotInstalled();
        if (a.flipped) revert AlreadyFlipped();
        if (newOwner == address(0)) revert ZeroAddress();
        a.owner = newOwner;
        emit OwnerChanged(msg.sender, newOwner);
    }

    // ---------------------------------------------------------------- the flip

    /// @notice Flip the calling account now, at any time. Permanent.
    function flip() external {
        _flip(msg.sender, true);
    }

    /// @notice The owner may flip at any time; once the alarm has tripped, anyone may.
    function flipFor(address account) external {
        AccountData storage a = _accounts[account];
        if (msg.sender != a.owner && !alarm.tripped()) revert NotAuthorized();
        _flip(account, true);
    }

    /// @notice For keepers. Requires a tripped alarm; skips accounts not installed or already flipped.
    function flipForMany(address[] calldata accounts) external {
        if (!alarm.tripped()) revert AlarmNotTripped();
        for (uint256 i = 0; i < accounts.length; i++) {
            _flip(accounts[i], false);
        }
    }

    function _flip(address account, bool strict) private {
        AccountData storage a = _accounts[account];
        if (!a.installed) {
            if (strict) revert NotInstalled();
            return;
        }
        if (a.flipped) {
            if (strict) revert AlreadyFlipped();
            return;
        }
        if (a.pqKeyHash == bytes32(0)) {
            if (strict) revert NoBackupKey();
            return;
        }
        a.flipped = true;
        emit Flipped(account, msg.sender, block.number);
    }

    // ---------------------------------------------------------------- validation

    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash) external override returns (uint256) {
        address account = userOp.sender;
        // Only the account may advance its own key chain (stops mempool griefing of one-time keys).
        if (msg.sender != account) return SIG_FAILED;
        AccountData storage a = _accounts[account];
        if (!a.installed) return SIG_FAILED;

        if (!a.flipped) {
            return _ecdsaOk(a.owner, userOpHash, userOp.signature) ? SIG_OK : SIG_FAILED;
        }

        bytes calldata sig = userOp.signature;
        if (sig.length != FLIPPED_SIG_LEN) return SIG_FAILED;
        bytes32 next = bytes32(sig[0:32]);
        if (next == bytes32(0)) return SIG_FAILED;
        bytes32 message = keccak256(abi.encodePacked(userOpHash, next));
        bytes32 t = WOTSPlus.tweak(block.chainid, address(this), account, a.keyIndex);
        if (WOTSPlus.recoverPkHash(t, message, sig[32:]) != a.pqKeyHash) return SIG_FAILED;

        a.pqKeyHash = next;
        a.keyIndex += 1;
        emit KeyRotated(account, a.keyIndex, next);
        return SIG_OK;
    }

    /// @notice ERC-1271 path. Valid for the owner's ECDSA signature before the flip; always invalid after it,
    /// because a one-time signature cannot be checked from a view call without leaving the key usable twice.
    function isValidSignatureWithSender(address, bytes32 hash, bytes calldata data) external view override returns (bytes4) {
        AccountData storage a = _accounts[msg.sender];
        if (!a.installed || a.flipped) return ERC1271_BAD;
        return _ecdsaOk(a.owner, hash, data) ? ERC1271_OK : ERC1271_BAD;
    }

    function _ecdsaOk(address owner, bytes32 hash, bytes calldata sig) private pure returns (bool) {
        if (sig.length != 65) return false;
        (address r1,,) = ECDSA.tryRecover(hash, sig);
        if (r1 == owner && r1 != address(0)) return true;
        (address r2,,) = ECDSA.tryRecover(MessageHashUtils.toEthSignedMessageHash(hash), sig);
        return r2 == owner && r2 != address(0);
    }

    // ---------------------------------------------------------------- views

    function accountData(address account) external view returns (AccountData memory) {
        return _accounts[account];
    }

    function isFlipped(address account) external view returns (bool) {
        return _accounts[account].flipped;
    }

    function keyIndexOf(address account) external view returns (uint64) {
        return _accounts[account].keyIndex;
    }
}
