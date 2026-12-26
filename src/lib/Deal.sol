// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Deal
/// @notice Shuffles 0..count-1 with a seed, one card at a time, so a crowd can be split into boxes after the
///         draw. Until the seed is public nobody can tell who will share a box with whom, so nobody can
///         surround somebody else with tickets of their own.
/// @dev A four-round Feistel network on the smallest even-bit domain that holds `count`, walked until the value
///      falls inside the range. It is a permutation: every index is dealt exactly once.
library Deal {
    function at(uint256 position, uint256 count, bytes32 seed) internal pure returns (uint256 index) {
        uint256 half = 1;
        while (1 << (2 * half) < count) ++half;
        uint256 mask = (1 << half) - 1;
        index = position;
        do {
            uint256 left = index >> half;
            uint256 right = index & mask;
            for (uint256 round; round < 4; ++round) {
                uint256 mixed = uint256(keccak256(abi.encode(seed, round, right))) & mask;
                (left, right) = (right, left ^ mixed);
            }
            index = (left << half) | right;
        } while (index >= count);
    }
}
