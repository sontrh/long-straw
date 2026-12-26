// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {BLS} from "src/lib/BLS.sol";
import {OneOfMany} from "src/lib/OneOfMany.sol";

/// @notice Makes the proofs OneOfMany checks. Test code only: a prover's secrets have no place on a chain.
/// @dev Written from the equations in OneOfMany, apart from js/proof.js, so the tests can make any crowd they
///      like and the two provers check each other.
library Prover {
    uint256 private constant Q = BLS.Q;
    bytes private constant SCOPE_TAG = "LONG-STRAW-V1-SCOPE-WITH-BLS12381G1_XMD:SHA-256_SSWU_RO_";

    struct Witness {
        uint256 index;
        uint256 secret;
        uint256 entropy;
    }

    struct Masks {
        uint256 m;
        uint256[4][4] a;
        uint256[4][4] s;
        uint256 rA;
        uint256 rB;
        uint256 rC;
        uint256 rD;
        uint256[4] rho;
        uint256 tagSecret;
    }

    function publicKey(uint256 secret) internal view returns (bytes memory) {
        return _pack(BLS.msm(abi.encodePacked(BLS.pad(_base(0)), secret)));
    }

    function tag(uint256 secret, bytes32 scope) internal view returns (bytes memory) {
        return _pack(_scopeTimes(scope, secret));
    }

    function prove(bytes memory ring, bytes32 scope, bytes32 message, Witness memory witness)
        internal
        view
        returns (bytes memory)
    {
        return _prove(ring, scope, message, witness, _masks(OneOfMany.digits(ring.length / 96), witness));
    }

    /// @notice A cheat: instead of one 1, the first row of digits holds whatever the caller likes. For a crowd of
    ///         four that claims a mix of several keys. The checks on the digits exist to refuse this.
    function proveMix(bytes memory ring, bytes32 scope, bytes32 message, Witness memory witness, uint256[4] memory mix)
        internal
        view
        returns (bytes memory)
    {
        Masks memory k = _masks(1, witness);
        k.s[0] = mix;
        return _prove(ring, scope, message, witness, k);
    }

    /// @notice A cheat: everything is honest except the tag, which is made from another secret.
    function proveWithTag(bytes memory ring, bytes32 scope, bytes32 message, Witness memory witness, uint256 tagSecret)
        internal
        view
        returns (bytes memory)
    {
        Masks memory k = _masks(OneOfMany.digits(ring.length / 96), witness);
        k.tagSecret = tagSecret;
        return _prove(ring, scope, message, witness, k);
    }

    function _prove(bytes memory ring, bytes32 scope, bytes32 message, Witness memory witness, Masks memory k)
        private
        view
        returns (bytes memory)
    {
        bytes memory head = abi.encodePacked(tag(k.tagSecret, scope), _digitCommitments(k));
        head = abi.encodePacked(head, _keyCommitments(k, ring), _scopeCommitments(k, scope));
        uint256 x = uint256(
            keccak256(abi.encodePacked(keccak256("Long Straw one-of-many v1"), scope, message, keccak256(ring), head))
        ) % Q;
        return abi.encodePacked(head, _answers(k, x, witness.secret));
    }

    function _masks(uint256 m, Witness memory witness) private pure returns (Masks memory k) {
        k.m = m;
        k.tagSecret = witness.secret;
        uint256 nonce;
        uint256 rest = witness.index;
        for (uint256 j; j < m; ++j) {
            k.s[j][rest & 3] = 1;
            rest >>= 2;
            uint256 sum;
            for (uint256 i = 1; i < 4; ++i) {
                k.a[j][i] = _random(witness, ++nonce);
                sum = addmod(sum, k.a[j][i], Q);
            }
            k.a[j][0] = Q - sum;
            k.rho[j] = _random(witness, ++nonce);
        }
        k.rA = _random(witness, ++nonce);
        k.rB = _random(witness, ++nonce);
        k.rC = _random(witness, ++nonce);
        k.rD = _random(witness, ++nonce);
    }

    /// @dev A, B, C, D.
    function _digitCommitments(Masks memory k) private view returns (bytes memory) {
        uint256[4][4] memory c;
        uint256[4][4] memory d;
        for (uint256 j; j < k.m; ++j) {
            for (uint256 i; i < 4; ++i) {
                uint256 a = k.a[j][i];
                c[j][i] = mulmod(a, addmod(1, Q - addmod(k.s[j][i], k.s[j][i], Q), Q), Q);
                d[j][i] = Q - mulmod(a, a, Q);
            }
        }
        return abi.encodePacked(
            _commit(k.m, k.a, k.rA), _commit(k.m, k.s, k.rB), _commit(k.m, c, k.rC), _commit(k.m, d, k.rD)
        );
    }

    /// @dev X_j: the lower coefficients of every key's weight, hidden by rho_j G.
    function _keyCommitments(Masks memory k, bytes memory ring) private view returns (bytes memory out) {
        uint256 last = ring.length / 96 - 1;
        // One list of (point, scalar) pairs, G first. Only the scalars change from one X to the next.
        bytes memory pairs = new bytes(160 * (last + 2));
        _write(pairs, 0, OneOfMany.BASES, 0);
        for (uint256 i; i <= last; ++i) {
            _write(pairs, i + 1, ring, i);
        }
        uint256[4][] memory scalars = new uint256[4][](last + 1);
        for (uint256 i; i < 1 << (2 * k.m); ++i) {
            uint256[5] memory weight = _weight(k, i);
            uint256[4] memory total = scalars[i < last ? i : last];
            for (uint256 j; j < k.m; ++j) {
                total[j] = addmod(total[j], weight[j], Q);
            }
        }
        for (uint256 j; j < k.m; ++j) {
            _writeScalar(pairs, 0, k.rho[j]);
            for (uint256 i; i <= last; ++i) {
                _writeScalar(pairs, i + 1, scalars[i][j]);
            }
            out = abi.encodePacked(out, _pack(BLS.msm(pairs)));
        }
    }

    /// @dev The coefficients of prod_j (s_j,i_j x + a_j,i_j), the constant one first.
    function _weight(Masks memory k, uint256 i) private pure returns (uint256[5] memory poly) {
        poly[0] = 1;
        for (uint256 j; j < k.m; ++j) {
            uint256 digit = (i >> (2 * j)) & 3;
            uint256 a = k.a[j][digit];
            uint256 s = k.s[j][digit];
            for (uint256 p = j + 1; p > 0; --p) {
                poly[p] = addmod(mulmod(poly[p], a, Q), mulmod(poly[p - 1], s, Q), Q);
            }
            poly[0] = mulmod(poly[0], a, Q);
        }
    }

    /// @dev Y_j = rho_j H.
    function _scopeCommitments(Masks memory k, bytes32 scope) private view returns (bytes memory out) {
        for (uint256 j; j < k.m; ++j) {
            out = abi.encodePacked(out, _pack(_scopeTimes(scope, k.rho[j])));
        }
    }

    function _answers(Masks memory k, uint256 x, uint256 secret) private pure returns (bytes memory out) {
        uint256 z = secret;
        uint256 lower;
        uint256 power = 1;
        for (uint256 j; j < k.m; ++j) {
            for (uint256 i = 1; i < 4; ++i) {
                out = abi.encodePacked(out, addmod(mulmod(k.s[j][i], x, Q), k.a[j][i], Q));
            }
            z = mulmod(z, x, Q);
            lower = addmod(lower, mulmod(k.rho[j], power, Q), Q);
            power = mulmod(power, x, Q);
        }
        uint256 zA = addmod(mulmod(k.rB, x, Q), k.rA, Q);
        uint256 zC = addmod(mulmod(k.rC, x, Q), k.rD, Q);
        return abi.encodePacked(out, zA, zC, addmod(z, Q - lower, Q));
    }

    function _commit(uint256 m, uint256[4][4] memory table, uint256 blind) private view returns (bytes memory) {
        bytes memory pairs = new bytes(160 * (4 * m + 1));
        bytes memory bases = OneOfMany.BASES;
        _write(pairs, 0, bases, 0);
        _writeScalar(pairs, 0, blind);
        for (uint256 i; i < 4 * m; ++i) {
            _write(pairs, i + 1, bases, i + 1);
            _writeScalar(pairs, i + 1, table[i / 4][i % 4]);
        }
        return _pack(BLS.msm(pairs));
    }

    function _write(bytes memory pairs, uint256 place, bytes memory points, uint256 from) private pure {
        assembly ("memory-safe") {
            let to := add(add(pairs, 32), mul(place, 160))
            let point := add(add(points, 32), mul(from, 96))
            mcopy(add(to, 16), point, 48)
            mcopy(add(to, 80), add(point, 48), 48)
        }
    }

    function _writeScalar(bytes memory pairs, uint256 place, uint256 scalar) private pure {
        assembly ("memory-safe") {
            mstore(add(add(pairs, 160), mul(place, 160)), scalar)
        }
    }

    function _scopeTimes(bytes32 scope, uint256 scalar) private view returns (bytes memory) {
        return BLS.msm(abi.encodePacked(BLS.hashToG1(scope, SCOPE_TAG), scalar));
    }

    function _random(Witness memory witness, uint256 nonce) private pure returns (uint256) {
        return uint256(keccak256(abi.encode(witness, nonce))) % (Q - 1) + 1;
    }

    function _base(uint256 i) private pure returns (bytes memory) {
        return _slice(OneOfMany.BASES, i * 96);
    }

    function _slice(bytes memory from, uint256 start) private pure returns (bytes memory out) {
        out = new bytes(96);
        assembly ("memory-safe") {
            mcopy(add(out, 32), add(add(from, 32), start), 96)
        }
    }

    /// @dev From the precompiles' 128 bytes to 96.
    function _pack(bytes memory padded) private pure returns (bytes memory out) {
        out = new bytes(96);
        assembly ("memory-safe") {
            mcopy(add(out, 32), add(padded, 48), 48)
            mcopy(add(out, 80), add(padded, 112), 48)
        }
    }
}
