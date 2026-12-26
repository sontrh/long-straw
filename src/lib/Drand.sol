// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {BLS} from "./BLS.sol";

/// @title drand quicknet
/// @notice A public random number every three seconds, signed by a network of independent operators. Nobody can
///         know a round's number before its time, and anybody can check it afterwards.
/// @dev Chain 52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971: BLS12-381, signatures in G1.
library Drand {
    uint64 internal constant GENESIS = 1692803367;
    uint64 internal constant PERIOD = 3;

    bytes private constant TAG = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";

    /// @dev Minus the generator of G2, padded.
    bytes private constant NEG_G2 =
        hex"00000000000000000000000000000000024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80000000000000000000000000000000013e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e000000000000000000000000000000000d1b3cc2c7027888be51d9ef691d77bcb679afda66c73f17f9ee3837a55024f78c71363275a75d75d86bab79f74782aa0000000000000000000000000000000013fa4d4a0ad8b1ce186ed5061789213d993923066dddaf1040bc3ff59f825c78df74f2d75467e25e0f55f8a00fa030ed";

    /// @dev The network's public key, on G2, padded.
    bytes private constant PUBLIC_KEY =
        hex"000000000000000000000000000000000d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a0000000000000000000000000000000003cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d106451000000000000000000000000000000000e5db2b6bfbb01c867749cadffca88b36c24f3012ba09fc4d3022c5c37dce0f977d3adb5d183c7477c442b1f045152730000000000000000000000000000000001a714f2edb74119a2f2b0d5a7c75ba902d163700a61bc224ededd8e63aef7be1aaf8e93d7a9718b047ccddb3eb5d68b";

    /// @dev Half of the field prime: which of the two square roots a compressed point means.
    uint256 private constant HALF_HIGH = 0x0d0088f51cbff34d258dd3db21a5d66b;
    uint256 private constant HALF_LOW = 0xb23ba5c279c2895fb39869507b587b120f55ffff58a9ffffdcff7fffffffd555;

    /// @notice The first round published at or after `time`.
    function roundAt(uint256 time) internal pure returns (uint64) {
        if (time <= GENESIS) return 1;
        return uint64((time - GENESIS + PERIOD - 1) / PERIOD + 1);
    }

    /// @notice When a round is published.
    function timeOf(uint64 round) internal pure returns (uint256) {
        return GENESIS + uint256(round - 1) * PERIOD;
    }

    /// @notice Is `signature` (packed, 96 bytes) the network's signature on `round`?
    function verify(uint64 round, bytes memory signature) internal view returns (bool) {
        if (signature.length != 96) return false;
        bytes memory hashed = BLS.hashToG1(sha256(abi.encodePacked(round)), TAG);
        return BLS.pairing(abi.encodePacked(BLS.pad(signature), NEG_G2, hashed, PUBLIC_KEY));
    }

    /// @notice The round's random number: the same value drand itself publishes next to the signature.
    /// @dev SHA-256 of the signature in compressed form.
    function randomness(bytes memory signature) internal pure returns (bytes32) {
        uint256 yHigh;
        uint256 yLow;
        bytes memory compressed = new bytes(48);
        assembly ("memory-safe") {
            mcopy(add(compressed, 32), add(signature, 32), 48)
            yHigh := shr(128, mload(add(signature, 80)))
            yLow := mload(add(signature, 96))
        }
        bool larger = yHigh > HALF_HIGH || (yHigh == HALF_HIGH && yLow > HALF_LOW);
        compressed[0] |= larger ? bytes1(0xa0) : bytes1(0x80);
        return sha256(compressed);
    }
}
