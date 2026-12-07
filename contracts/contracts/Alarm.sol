// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ShortWeierstrass} from "./lib/ShortWeierstrass.sol";

/// @title Quellkey Alarm
/// @notice Three discrete-log bounties on small standard curves and one public flag.
/// Claiming a bounty means revealing k with k·G = Q; the contract checks the answer itself.
/// The flag trips the first time a tier at or above `thresholdTier` breaks, or once by the guardian,
/// and can never be reset. Immutable: no owner, no admin, no upgrade.
///
/// Challenge points come from a public seed by hashing onto the curve:
///   x = keccak256(seed ‖ uint8 tier ‖ uint32 counter) mod p, counter = 0, 1, … until x³ + ax + b is a square,
///   y = the smaller square root.
/// The constructor re-checks every step, so the deployer cannot plant a point whose key it knows.
contract Alarm {
    using ShortWeierstrass for ShortWeierstrass.Curve;

    uint8 public constant TIERS = 3;

    struct Tier {
        uint256 qx;
        uint256 qy;
        uint256 bounty;
        uint32 counter;
        bool broken;
    }

    bytes32 public immutable seed;
    uint8 public immutable thresholdTier;
    uint64 public immutable revealDelay; // in block.number units (L1 blocks on Robinhood Chain)
    address public immutable guardian;

    bool public tripped;
    uint256 public trippedAtBlock;
    bool public guardianUsed;

    Tier[3] private _tiers;
    mapping(bytes32 => uint256) public commitBlock; // claim hash => block.number of commit

    event Funded(uint8 indexed tier, address indexed from, uint256 amount, uint256 newBounty);
    event ClaimCommitted(bytes32 indexed commitHash, address indexed claimer, uint256 blockNumber);
    event TierBroken(uint8 indexed tier, address indexed claimer, uint256 k, uint256 bounty, uint256 blockNumber);
    event Tripped(uint256 blockNumber, uint8 tier, bool byGuardian);

    error BadTier();
    error BadThreshold();
    error ZeroGuardian();
    error BadDerivation(uint8 tier, uint32 counter);
    error NoValue();
    error TierAlreadyBroken();
    error AlreadyCommitted();
    error NoCommit();
    error RevealTooEarly(uint256 revealableAt);
    error InvalidScalar();
    error WrongKey();
    error PayoutFailed();
    error NotGuardian();
    error AlreadyTripped();

    constructor(
        bytes32 seed_,
        uint8 thresholdTier_,
        uint64 revealDelay_,
        address guardian_,
        uint256[3] memory qx,
        uint256[3] memory qy,
        uint32[3] memory counters
    ) {
        if (thresholdTier_ >= TIERS) revert BadThreshold();
        if (guardian_ == address(0)) revert ZeroGuardian();
        seed = seed_;
        thresholdTier = thresholdTier_;
        revealDelay = revealDelay_;
        guardian = guardian_;
        for (uint8 t = 0; t < TIERS; t++) {
            _checkDerivation(t, qx[t], qy[t], counters[t]);
            _tiers[t] = Tier(qx[t], qy[t], 0, counters[t], false);
        }
    }

    // ---------------------------------------------------------------- curves

    function curve(uint8 tier) public pure returns (ShortWeierstrass.Curve memory c) {
        if (tier == 0) {
            c = ShortWeierstrass.Curve(
                0x00FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF7FFFFFFF,
                0x00FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF7FFFFFFC,
                0x001C97BEFC54BD7A8B65ACF89F81D4D4ADC565FA45,
                0x004A96B5688EF573284664698968C38BB913CBFC82,
                0x0023A628553168947D59DCC912042351377AC5FB32,
                0x0100000000000000000001F4C8F927AED3CA752257
            );
        } else if (tier == 1) {
            c = ShortWeierstrass.Curve(
                0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFFFFFFFFFFFF,
                0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFFFFFFFFFFFC,
                0x64210519E59C80E70FA7E9AB72243049FEB8DEECC146B9B1,
                0x188DA80EB03090F67CBF20EB43A18800F4FF0AFD82FF1012,
                0x07192B95FFC8DA78631011ED6B24CDD573F977A11E794811,
                0xFFFFFFFFFFFFFFFFFFFFFFFF99DEF836146BC9B1B4D22831
            );
        } else if (tier == 2) {
            c = ShortWeierstrass.Curve(
                0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF000000000000000000000001,
                0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFFFFFFFFFFFFFFFFFFFE,
                0xB4050A850C04B3ABF54132565044B0B7D7BFD8BA270B39432355FFB4,
                0xB70E0CBD6BB4BF7F321390B94A03C1D356C21122343280D6115C1D21,
                0xBD376388B5F723FB4C22DFE6CD4375A05A07476444D5819985007E34,
                0xFFFFFFFFFFFFFFFFFFFFFFFFFFFF16A2E0B8F03E13DD29455C5C2A3D
            );
        } else {
            revert BadTier();
        }
    }

    function tierInfo(uint8 tier) external pure returns (string memory name, uint16 bits) {
        if (tier == 0) return ("secp160r1", 160);
        if (tier == 1) return ("secp192r1", 192);
        if (tier == 2) return ("secp224r1", 224);
        revert BadTier();
    }

    function _checkDerivation(uint8 t, uint256 qx, uint256 qy, uint32 counter) internal view virtual {
        ShortWeierstrass.Curve memory c = curve(t);
        uint256 half = (c.p - 1) / 2;
        for (uint32 i = 0; i < counter; i++) {
            uint256 x = uint256(keccak256(abi.encodePacked(seed, t, i))) % c.p;
            uint256 r = c.rhs(x);
            // every skipped counter must really miss the curve: r is a non-residue
            if (r == 0 || ShortWeierstrass.modExp(r, half, c.p) != c.p - 1) revert BadDerivation(t, i);
        }
        uint256 x0 = uint256(keccak256(abi.encodePacked(seed, t, counter))) % c.p;
        if (x0 != qx || !c.onCurve(qx, qy) || qy > c.p - qy) revert BadDerivation(t, counter);
    }

    // ---------------------------------------------------------------- bounties

    function fund(uint8 tier) external payable {
        if (tier >= TIERS) revert BadTier();
        if (msg.value == 0) revert NoValue();
        Tier storage tr = _tiers[tier];
        if (tr.broken) revert TierAlreadyBroken();
        tr.bounty += msg.value;
        emit Funded(tier, msg.sender, msg.value, tr.bounty);
    }

    function claimHash(uint256 k, address claimer, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(k, claimer, salt));
    }

    /// @notice Step 1: commit to keccak256(k ‖ claimer ‖ salt). The claimer's address is bound in,
    /// so an answer seen in the mempool at reveal time cannot be redirected.
    function commitClaim(bytes32 h) external {
        if (commitBlock[h] != 0) revert AlreadyCommitted();
        commitBlock[h] = block.number;
        emit ClaimCommitted(h, msg.sender, block.number);
    }

    /// @notice Step 2: reveal after `revealDelay` blocks. Pays the tier's bounty to the caller.
    function revealClaim(uint8 tier, uint256 k, bytes32 salt) external {
        if (tier >= TIERS) revert BadTier();
        Tier storage tr = _tiers[tier];
        if (tr.broken) revert TierAlreadyBroken();
        bytes32 h = claimHash(k, msg.sender, salt);
        uint256 cb = commitBlock[h];
        if (cb == 0) revert NoCommit();
        if (block.number < cb + revealDelay) revert RevealTooEarly(cb + revealDelay);
        ShortWeierstrass.Curve memory c = curve(tier);
        if (k == 0 || k >= c.n) revert InvalidScalar();
        (uint256 x, uint256 y, bool inf) = c.mulG(k);
        if (inf || x != tr.qx || y != tr.qy) revert WrongKey();

        uint256 amount = tr.bounty;
        tr.broken = true;
        tr.bounty = 0;
        delete commitBlock[h];
        emit TierBroken(tier, msg.sender, k, amount, block.number);
        if (tier >= thresholdTier && !tripped) _trip(tier, false);
        if (amount > 0) {
            (bool ok,) = msg.sender.call{value: amount}("");
            if (!ok) revert PayoutFailed();
        }
    }

    /// @notice The guardian may raise the flag early, once. It cannot lower it, move bounties or do anything else.
    function guardianTrip() external {
        if (msg.sender != guardian) revert NotGuardian();
        if (tripped) revert AlreadyTripped();
        guardianUsed = true;
        _trip(type(uint8).max, true);
    }

    function _trip(uint8 tier, bool byGuardian) private {
        tripped = true;
        trippedAtBlock = block.number;
        emit Tripped(block.number, tier, byGuardian);
    }

    // ---------------------------------------------------------------- views

    function getTier(uint8 tier) external view returns (Tier memory) {
        if (tier >= TIERS) revert BadTier();
        return _tiers[tier];
    }

    function tiers() external view returns (Tier[3] memory) {
        return _tiers;
    }

    function totalBounty() external view returns (uint256) {
        return _tiers[0].bounty + _tiers[1].bounty + _tiers[2].bounty;
    }
}
