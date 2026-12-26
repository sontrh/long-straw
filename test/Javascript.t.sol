// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {stdJson} from "forge-std/StdJson.sol";
import {Config, StrawLauncher} from "src/StrawLauncher.sol";
import {Table} from "test/support/Table.sol";

/// A draw of 300 entrants whose claims were all made by js/, down to the boxes and the winners.
contract JavascriptTest is Table {
    using stdJson for string;

    function test_claimsMadeInTheBrowserAreAccepted() public {
        string memory json = vm.readFile("test/fixtures/draw.json");
        Config memory c = _config();
        c.seats = json.readUint(".seats");
        straw = _create(c);
        assertEq(address(straw), json.readAddress(".launcher"), "stale fixture: run LAUNCHER=<left> npm run fixtures");

        bytes memory keys = json.readBytes(".keys");
        uint256 count = json.readUint(".count");
        for (uint256 i; i < count; ++i) {
            _enterWith(_wallet(i), _slice(keys, i * 96));
        }
        _draw();
        assertEq(straw.scope(), json.readBytes32(".scope"));

        assertEq(straw.boxes(), 2);
        assertEq(straw.boxKeys(0).length, 150 * 96);
        bytes memory second = straw.boxKeys(1);
        uint256[] memory members = json.readUintArray(".secondBox");
        assertEq(second.length, members.length * 96);
        for (uint256 i; i < members.length; ++i) {
            assertEq(_slice(second, i * 96), _slice(keys, members[i] * 96));
        }

        straw.deal(0);
        straw.deal(1);
        for (uint256 i; i < 6; ++i) {
            string memory at = string.concat(".claims[", vm.toString(i), "]");
            bytes memory proof = json.readBytes(string.concat(at, ".proof"));
            address recipient = json.readAddress(string.concat(at, ".recipient"));
            uint256 box = json.readUint(string.concat(at, ".box"));
            uint256 before = gasleft();
            straw.claim(box, recipient, proof);
            emit log_named_uint("gas for a claim among 150", before - gasleft());
            assertEq(straw.claims(i, i + 1)[0].straw, json.readBytes32(string.concat(at, ".straw")));
        }
        for (uint256 i; i < 6; ++i) {
            assertEq(_seat(i), json.readBool(string.concat(".claims[", vm.toString(i), "].seat")));
        }
    }
}
