// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title BLS12-381 through the EIP-2537 precompiles
/// @notice Points are kept packed: x then y, 48 bytes each. The precompiles want 64 bytes per coordinate,
///         so points are padded only where they are used.
library BLS {
    /// @notice The order of the group.
    uint256 internal constant Q = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;

    bytes private constant FIELD =
        hex"1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaab";

    address private constant MODEXP = address(0x05);
    address private constant G1_ADD = address(0x0b);
    address private constant G1_MSM = address(0x0c);
    address private constant PAIRING = address(0x0f);
    address private constant MAP_TO_G1 = address(0x10);

    error PrecompileFailed();

    /// @notice Hash 32 bytes to a point nobody knows the discrete logarithm of.
    /// @dev RFC 9380, suite BLS12381G1_XMD:SHA-256_SSWU_RO_, with `tag` as the domain separation tag.
    ///      Returned padded (128 bytes), ready for the precompiles.
    function hashToG1(bytes32 message, bytes memory tag) internal view returns (bytes memory) {
        bytes memory suffix = abi.encodePacked(tag, uint8(tag.length));
        bytes32 b0 = sha256(abi.encodePacked(bytes32(0), bytes32(0), message, uint16(128), uint8(0), suffix));
        bytes32 b1 = sha256(abi.encodePacked(b0, uint8(1), suffix));
        bytes32 b2 = sha256(abi.encodePacked(b0 ^ b1, uint8(2), suffix));
        bytes32 b3 = sha256(abi.encodePacked(b0 ^ b2, uint8(3), suffix));
        bytes32 b4 = sha256(abi.encodePacked(b0 ^ b3, uint8(4), suffix));
        return _call(G1_ADD, abi.encodePacked(_map(b1, b2), _map(b3, b4)));
    }

    /// @notice Sum of scalar * point over (128-byte point, 32-byte scalar) pairs.
    /// @dev The precompile refuses points off the curve or outside the prime-order group.
    function msm(bytes memory pairs) internal view returns (bytes memory) {
        return _call(G1_MSM, pairs);
    }

    /// @notice True if the product of the pairings is one.
    function pairing(bytes memory pairs) internal view returns (bool) {
        return abi.decode(_call(PAIRING, pairs), (uint256)) == 1;
    }

    /// @notice True for a point that can be somebody's public key: in the prime-order group, and not infinity.
    function isKey(bytes memory point) internal view returns (bool) {
        if (point.length != 96) return false;
        // One multiplication costs 12,000 gas. A refused point burns all the gas it was given, so give little.
        (bool ok, bytes memory product) = G1_MSM.staticcall{gas: 20_000}(abi.encodePacked(pad(point), uint256(1)));
        return ok && keccak256(product) != keccak256(new bytes(128));
    }

    /// @notice Pad a packed 96-byte point to the precompiles' 128 bytes.
    function pad(bytes memory point) internal pure returns (bytes memory padded) {
        padded = new bytes(128);
        assembly ("memory-safe") {
            mcopy(add(padded, 48), add(point, 32), 48)
            mcopy(add(padded, 112), add(point, 80), 48)
        }
    }

    function _map(bytes32 a, bytes32 b) private view returns (bytes memory) {
        // 64 uniform bytes reduced modulo the field prime, as the RFC asks.
        bytes memory element =
            _call(MODEXP, abi.encodePacked(uint256(64), uint256(1), uint256(48), a, b, uint8(1), FIELD));
        return _call(MAP_TO_G1, abi.encodePacked(bytes16(0), element));
    }

    function _call(address precompile, bytes memory input) private view returns (bytes memory output) {
        bool ok;
        (ok, output) = precompile.staticcall(input);
        if (!ok || output.length == 0) revert PrecompileFailed();
    }
}
