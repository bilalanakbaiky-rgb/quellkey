// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Test-only: compile the real ERC-4337 v0.7 EntryPoint and the ERC-7579 reference account
// (contracts/compat/erc7579, vendored from erc7579-implementation 0.3.1) for the compatibility tests.
// None of this is deployed by scripts/deploy.js.
import {EntryPoint} from "@account-abstraction/contracts/core/EntryPoint.sol";
import {EntryPointSimulations} from "@account-abstraction/contracts/core/EntryPointSimulations.sol";
import {MSAAdvanced} from "./erc7579/MSAAdvanced.sol";
import {MSAFactory} from "./erc7579/MSAFactory.sol";
import {Bootstrap} from "./erc7579/utils/Bootstrap.sol";

/// @dev Plain counter the test account calls through `execute`.
contract Target {
    uint256 public hits;
    address public lastCaller;

    function hit() external payable {
        hits += 1;
        lastCaller = msg.sender;
    }
}
