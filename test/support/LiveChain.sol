// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";

/// Tests on a copy of a live chain. A public node may not have the newest block yet, so the copy starts five blocks back.
abstract contract LiveChain is Test {
    function copy(string memory url) internal {
        bytes memory newest = vm.rpc(url, "eth_blockNumber", "[]");
        vm.createSelectFork(url, (uint256(bytes32(newest)) >> (256 - 8 * newest.length)) - 5);
    }
}
