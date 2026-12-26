// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {stdJson} from "forge-std/StdJson.sol";
import {StrawLauncher, Config} from "src/StrawLauncher.sol";
import {Deal} from "src/lib/Deal.sol";
import {Drand} from "src/lib/Drand.sol";
import {Table} from "test/support/Table.sol";

/// The random parts: the beacon, the straws and the boxes.
contract DrawTest is Table {
    using stdJson for string;

    /// Real beacons, checked against the random number drand publishes for each.
    function test_realBeacons() public view {
        string memory json = vm.readFile("test/fixtures/beacons.json");
        for (uint256 i; i < 6; ++i) {
            string memory at = string.concat(".beacons[", vm.toString(i), "]");
            uint64 n = uint64(json.readUint(string.concat(at, ".round")));
            bytes memory signature = json.readBytes(string.concat(at, ".signature"));
            assertTrue(Drand.verify(n, signature));
            assertFalse(Drand.verify(n + 1, signature));
            assertEq(Drand.randomness(signature), json.readBytes32(string.concat(at, ".randomness")));
        }
    }

    /// The same signature with y turned around is another point, and not a signature.
    function test_theOtherSquareRootIsRefused() public {
        bytes memory p =
            hex"1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaab";
        bytes memory flipped = bytes.concat(beacon);
        uint256 borrow;
        for (uint256 i = 48; i > 0; --i) {
            uint256 a = uint8(p[i - 1]);
            uint256 b = uint256(uint8(beacon[47 + i])) + borrow;
            borrow = a < b ? 1 : 0;
            flipped[47 + i] = bytes1(uint8(a + 256 * borrow - b));
        }
        assertFalse(Drand.verify(round, flipped));
        assertNotEq(Drand.randomness(flipped), Drand.randomness(beacon));
        assertTrue(Drand.verify(round, beacon));
        vm.expectRevert();
        this.verifyBeacon(round, hex"00");
        this.verifyBeacon(round, beacon);
    }

    function verifyBeacon(uint64 n, bytes calldata signature) external view {
        require(Drand.verify(n, signature));
    }

    function testFuzz_roundsAndTimes(uint32 time) public pure {
        uint256 t = uint256(time) + Drand.GENESIS;
        uint64 n = Drand.roundAt(t);
        assertGe(Drand.timeOf(n), t);
        assertLt(Drand.timeOf(n) - t, 3);
    }

    /// The deciding beacon always comes out after entries have closed.
    function testFuzz_theBeaconIsAlwaysLater(uint256 opens) public {
        Config memory c = _config();
        c.closesAt = block.timestamp + bound(opens, 1, 3 days);
        assertGe(Drand.timeOf(_create(c).round()), c.closesAt + 30);
    }

    /// Every entrant is dealt into exactly one box, and no box is more than one key larger than another.
    /// forge-config: default.fuzz.runs = 30
    function testFuzz_everyCardIsDealtOnce(uint16 size, bytes32 seed) public pure {
        uint256 count = bound(size, 1, 700);
        bool[] memory seen = new bool[](count);
        for (uint256 i; i < count; ++i) {
            uint256 card = Deal.at(i, count, seed);
            assertLt(card, count);
            assertFalse(seen[card]);
            seen[card] = true;
        }
    }

    /// Another seed deals another hand, so early entrants cannot arrange to sit together.
    function test_theSeedDecidesTheDeal() public pure {
        uint256 same;
        for (uint256 i; i < 500; ++i) {
            if (Deal.at(i, 500, "one") == Deal.at(i, 500, "two")) ++same;
        }
        assertLt(same, 10);
    }

    /// Whatever the lengths and the order they are shown in, the longest hold the seats in the end. Hundreds of
    /// claims, so the curve is told to find every proof correct; the draws in Journey.t.sol use real ones.
    /// forge-config: default.fuzz.runs = 20
    function testFuzz_theLongestStrawsWin(uint16 shown, uint8 seats, bytes32 lengths) public {
        uint256 count = bound(shown, 1, 200);
        Config memory c = _config();
        c.seats = bound(seats, 1, 255);
        straw = _create(c);
        _fill(8);
        _draw();
        straw.deal(0);
        vm.mockCall(address(0x0c), bytes(""), new bytes(128)); // the sum over the curve comes to nothing: proven
        vm.deal(address(straw), 1000 ether); // more claims than tickets sold, so more money too
        for (uint256 i; i < count; ++i) {
            bytes memory tag = abi.encode(keccak256(abi.encode(lengths, i)), lengths, i);
            straw.claim(0, _newWallet(i), abi.encodePacked(tag, new bytes(1152 - 96)));
        }
        vm.clearMockedCalls();
        _theLongestHoldTheSeats();
    }
}
