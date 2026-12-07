// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ShortWeierstrass
/// @notice Scalar multiplication on y² = x³ + ax + b with a = p − 3 (the SEC "r1" curves),
/// for primes below 2^256. Jacobian coordinates, double-and-add, one modular inverse at the end
/// through the modexp precompile (0x05). Not constant time: it only ever checks public answers.
library ShortWeierstrass {
    struct Curve {
        uint256 p;
        uint256 a;
        uint256 b;
        uint256 gx;
        uint256 gy;
        uint256 n;
    }

    /// @notice base^exp mod m via the modexp precompile.
    function modExp(uint256 base, uint256 e, uint256 m) internal view returns (uint256 r) {
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, 32)
            mstore(add(ptr, 0x20), 32)
            mstore(add(ptr, 0x40), 32)
            mstore(add(ptr, 0x60), base)
            mstore(add(ptr, 0x80), e)
            mstore(add(ptr, 0xa0), m)
            if iszero(staticcall(gas(), 0x05, ptr, 0xc0, ptr, 0x20)) { revert(0, 0) }
            r := mload(ptr)
        }
    }

    /// @notice x³ + ax + b mod p.
    function rhs(Curve memory c, uint256 x) internal pure returns (uint256) {
        uint256 p = c.p;
        uint256 x3 = mulmod(mulmod(x, x, p), x, p);
        return addmod(addmod(x3, mulmod(c.a, x, p), p), c.b, p);
    }

    function onCurve(Curve memory c, uint256 x, uint256 y) internal pure returns (bool) {
        if (x >= c.p || y >= c.p) return false;
        return mulmod(y, y, c.p) == rhs(c, x);
    }

    /// @notice k·G in affine coordinates. `inf` is true for the point at infinity.
    function mulG(Curve memory c, uint256 k) internal view returns (uint256 x, uint256 y, bool inf) {
        return mul(c, k, c.gx, c.gy);
    }

    function mul(Curve memory c, uint256 k, uint256 px, uint256 py) internal view returns (uint256 x, uint256 y, bool inf) {
        uint256 p = c.p;
        uint256 X;
        uint256 Y;
        uint256 Z; // Z == 0 means infinity
        if (k == 0) return (0, 0, true);
        uint256 bit = 255;
        while ((k >> bit) & 1 == 0) bit--;
        // start at the top bit
        X = px;
        Y = py;
        Z = 1;
        while (bit > 0) {
            bit--;
            (X, Y, Z) = _double(p, X, Y, Z);
            if ((k >> bit) & 1 == 1) (X, Y, Z) = _addMixed(p, X, Y, Z, px, py);
        }
        if (Z == 0) return (0, 0, true);
        uint256 zi = modExp(Z, p - 2, p);
        uint256 zi2 = mulmod(zi, zi, p);
        x = mulmod(X, zi2, p);
        y = mulmod(Y, mulmod(zi2, zi, p), p);
    }

    /// dbl-2001-b (a = −3)
    function _double(uint256 p, uint256 X, uint256 Y, uint256 Z) private pure returns (uint256, uint256, uint256) {
        if (Z == 0 || Y == 0) return (0, 0, 0);
        uint256 delta = mulmod(Z, Z, p);
        uint256 gamma = mulmod(Y, Y, p);
        uint256 beta = mulmod(X, gamma, p);
        uint256 alpha = mulmod(3, mulmod(addmod(X, p - delta, p), addmod(X, delta, p), p), p);
        uint256 X3 = addmod(mulmod(alpha, alpha, p), p - mulmod(8, beta, p), p);
        uint256 yz = addmod(Y, Z, p);
        uint256 Z3 = addmod(addmod(mulmod(yz, yz, p), p - gamma, p), p - delta, p);
        uint256 Y3 = addmod(
            mulmod(alpha, addmod(mulmod(4, beta, p), p - X3, p), p),
            p - mulmod(8, mulmod(gamma, gamma, p), p),
            p
        );
        return (X3, Y3, Z3);
    }

    /// madd-2007-bl: Jacobian (X1,Y1,Z1) + affine (x2,y2)
    function _addMixed(uint256 p, uint256 X1, uint256 Y1, uint256 Z1, uint256 x2, uint256 y2)
        private
        pure
        returns (uint256, uint256, uint256)
    {
        if (Z1 == 0) return (x2, y2, 1);
        uint256 z1z1 = mulmod(Z1, Z1, p);
        uint256 u2 = mulmod(x2, z1z1, p);
        uint256 s2 = mulmod(y2, mulmod(Z1, z1z1, p), p);
        uint256 h = addmod(u2, p - X1, p);
        uint256 r = mulmod(2, addmod(s2, p - Y1, p), p);
        if (h == 0) {
            if (r == 0) return _double(p, X1, Y1, Z1);
            return (0, 0, 0);
        }
        uint256 hh = mulmod(h, h, p);
        uint256 i = mulmod(4, hh, p);
        uint256 j = mulmod(h, i, p);
        uint256 v = mulmod(X1, i, p);
        uint256 X3 = addmod(addmod(mulmod(r, r, p), p - j, p), p - mulmod(2, v, p), p);
        uint256 Y3 = addmod(mulmod(r, addmod(v, p - X3, p), p), p - mulmod(2, mulmod(Y1, j, p), p), p);
        uint256 zh = addmod(Z1, h, p);
        uint256 Z3 = addmod(addmod(mulmod(zh, zh, p), p - z1z1, p), p - hh, p);
        return (X3, Y3, Z3);
    }
}
