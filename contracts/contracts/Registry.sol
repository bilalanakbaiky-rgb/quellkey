// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAlarm, IERC7579AccountView} from "./interfaces/IQuellkey.sol";

/// @title Quellkey Registry
/// @notice Append-only record of post-quantum key hashes, one per account, kept as first + latest + count.
/// Every entry is also emitted as `Committed`; the log's block gives its time, and the full history is the
/// list of those logs. No owner, no admin, no delete, no upgrade. Writes close for good once the Alarm trips.
///
/// @dev ERC-4337 / ERC-7562 safe. A validator module calls `commitFor` from `onInstall`, and that may run in
/// the validation phase when the module is installed in the account's initCode. So the write path:
///   - touches only storage associated with the account (one struct at keccak256(account ‖ slot) + 0..2),
///   - never uses TIMESTAMP, NUMBER or other banned opcodes,
///   - only reads the Alarm (read-only access to a non-entity contract).
contract Registry {
    struct Record {
        bytes32 latest; // hash of the most recent one-time public key (key index 0 of a seed)
        bytes32 first; // hash of the first entry, never overwritten
        uint64 count; // number of entries
    }

    IAlarm public immutable alarm;
    mapping(address => Record) private _records;

    /// @param index 0 for the first entry of the account, then 1, 2, …
    event Committed(address indexed account, bytes32 indexed pqKeyHash, uint256 index, address committer);

    error AlarmTripped();
    error ZeroHash();
    error AlreadyCommitted();
    error NoCommitment();
    error NotInstalledValidator();

    constructor(IAlarm alarm_) {
        alarm = alarm_;
    }

    /// @notice First commitment for the caller (EOA or any contract).
    function commit(bytes32 pqKeyHash) external {
        if (_records[msg.sender].count != 0) revert AlreadyCommitted();
        _append(msg.sender, pqKeyHash);
    }

    /// @notice Append a new key hash for the caller. The first entry stays readable.
    function rotate(bytes32 newHash) external {
        if (_records[msg.sender].count == 0) revert NoCommitment();
        _append(msg.sender, newHash);
    }

    /// @notice Append an entry for an ERC-7579 account. The caller must be a validator module
    /// currently installed on `account`, so the commitment is still the account's own decision.
    function commitFor(address account, bytes32 pqKeyHash) external {
        // Low-level call: an EOA, a revert or malformed return data all count as "not installed".
        (bool ok, bytes memory ret) =
            account.staticcall(abi.encodeCall(IERC7579AccountView.isModuleInstalled, (1, msg.sender, "")));
        if (!ok || ret.length < 32 || abi.decode(ret, (uint256)) != 1) revert NotInstalledValidator();
        _append(account, pqKeyHash);
    }

    function _append(address account, bytes32 pqKeyHash) private {
        if (alarm.tripped()) revert AlarmTripped();
        if (pqKeyHash == bytes32(0)) revert ZeroHash();
        Record storage r = _records[account];
        uint64 index = r.count;
        if (index == 0) r.first = pqKeyHash;
        r.latest = pqKeyHash;
        r.count = index + 1;
        emit Committed(account, pqKeyHash, index, msg.sender);
    }

    /// @notice Latest key hash and number of entries. Zeros when the account has none.
    function commitmentOf(address account) external view returns (bytes32 pqKeyHash, uint256 count) {
        Record storage r = _records[account];
        return (r.latest, r.count);
    }

    /// @notice First, latest and count in one read.
    function recordOf(address account) external view returns (Record memory) {
        return _records[account];
    }

    function hasCommitment(address account) external view returns (bool) {
        return _records[account].count != 0;
    }

    function countOf(address account) external view returns (uint256) {
        return _records[account].count;
    }
}
