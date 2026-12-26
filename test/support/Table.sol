// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {StrawFactory} from "src/StrawFactory.sol";
import {Config, StrawLauncher} from "src/StrawLauncher.sol";
import {BLS} from "src/lib/BLS.sol";
import {Drand} from "src/lib/Drand.sol";
import {MockPortal, MockToken} from "test/support/MockPortal.sol";
import {Prover} from "test/support/Prover.sol";

/// @notice What the launcher tests share: a portal, a factory, a real beacon, and players who can prove things.
abstract contract Table is Test {
    using stdJson for string;

    uint256 internal constant TIP = 0.0002 ether;
    uint256 internal constant GAS_MONEY = 0.0003 ether;
    uint256 internal constant PRICE = 0.1 ether;

    MockPortal internal portal;
    StrawFactory internal factory;
    MockToken internal usd;
    StrawLauncher internal straw;
    address internal creator = address(uint160(0xC0DE0001));
    address internal carrier = address(uint160(0xC0DE0002));

    uint64 internal round;
    bytes internal beacon;
    bytes internal otherBeacon;
    bytes32 internal randomness;

    function setUp() public virtual {
        string memory json = vm.readFile("test/fixtures/beacons.json");
        round = uint64(json.readUint(".beacons[0].round"));
        beacon = json.readBytes(".beacons[0].signature");
        randomness = json.readBytes32(".beacons[0].randomness");
        otherBeacon = json.readBytes(".beacons[1].signature");
        vm.warp(_closing() - 1 days);

        portal = new MockPortal();
        factory = new StrawFactory(address(portal), TIP, GAS_MONEY);
        usd = new MockToken("USD", "USD", address(this), 0);
        portal.enable(address(usd));
        straw = _create(_config());
    }

    /// @dev Entries close so that the fixture's beacon is the one that decides.
    function _closing() internal view returns (uint256) {
        return Drand.timeOf(round) - 30;
    }

    function _config() internal view returns (Config memory c) {
        c.name = "Long Straw";
        c.symbol = "STRAW";
        c.meta = "bafkreig4y5nwb4izyilbbmiydumvkld446d4k7j4ohg3x3q2lfel3fo4yq";
        c.ticketPrice = PRICE;
        c.seats = 5;
        c.closesAt = _closing();
        c.claimWindow = 1 days;
        c.taxBps = 100;
    }

    function _create(Config memory c) internal returns (StrawLauncher) {
        vm.prank(creator);
        return StrawLauncher(portal.newLauncher(address(factory), abi.encode(c)));
    }

    // ── players ──

    function _wallet(uint256 i) internal pure returns (address) {
        return address(uint160(0xAAAA0000 + i));
    }

    /// @dev The wallet a player claims to. It never entered.
    function _newWallet(uint256 i) internal pure returns (address) {
        return address(uint160(0xBBBB0000 + i));
    }

    function _secret(uint256 i) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode("ticket", i))) % (BLS.Q - 1) + 1;
    }

    function _publicKey(uint256 i) internal view returns (bytes memory) {
        return Prover.publicKey(_secret(i));
    }

    function _enter(uint256 i) internal {
        _enterWith(_wallet(i), _publicKey(i));
    }

    function _enterWith(address wallet, bytes memory key) internal {
        address quote = straw.config().quoteToken;
        uint256 value = TIP + GAS_MONEY + (quote == address(0) ? PRICE : 0);
        vm.deal(wallet, value);
        if (quote != address(0)) {
            usd.mint(wallet, PRICE);
            vm.prank(wallet);
            usd.approve(address(straw), PRICE);
        }
        vm.prank(wallet);
        straw.enter{value: value}(key);
    }

    function _fill(uint256 count) internal {
        for (uint256 i; i < count; ++i) {
            _enter(i);
        }
    }

    function _draw() internal {
        vm.warp(_closing() + 30);
        straw.draw(beacon);
    }

    /// @dev Everything a player needs for a claim: which box, and the proof for this recipient.
    function _proof(uint256 i, address recipient) internal view returns (uint256 box, bytes memory proof) {
        bytes memory mine = _publicKey(i);
        for (;; ++box) {
            bytes memory ring = straw.boxKeys(box);
            for (uint256 at; at < ring.length / 96; ++at) {
                if (keccak256(_slice(ring, at * 96)) != keccak256(mine)) continue;
                proof =
                    Prover.prove(ring, straw.scope(), bytes32(bytes20(recipient)), Prover.Witness(at, _secret(i), i));
                return (box, proof);
            }
        }
    }

    function _claim(uint256 i) internal returns (bool seat) {
        (uint256 box, bytes memory proof) = _proof(i, _newWallet(i));
        vm.prank(carrier);
        straw.claim(box, _newWallet(i), proof);
        return _seat(straw.claimCount() - 1);
    }

    function _seat(uint256 number) internal view returns (bool) {
        return straw.claims(number, number + 1)[0].seat;
    }

    /// @dev The rule of the game, checked the slow way: no straw without a seat is longer than one with a seat,
    ///      and every seat is taken if there were straws enough.
    function _theLongestHoldTheSeats() internal view {
        StrawLauncher.Claim[] memory list = straw.claims(0, straw.claimCount());
        uint256 shortest = type(uint256).max;
        uint256 longestWithout;
        uint256 seats;
        for (uint256 i; i < list.length; ++i) {
            uint256 length = uint256(list[i].straw);
            if (list[i].seat) {
                ++seats;
                if (length < shortest) shortest = length;
            } else if (length > longestWithout) {
                longestWithout = length;
            }
        }
        uint256 offered = straw.config().seats;
        assertEq(seats, list.length < offered ? list.length : offered, "every seat is taken");
        assertEq(straw.seatsTaken(), seats);
        assertGt(shortest, longestWithout, "by the longest");
    }

    function _slice(bytes memory from, uint256 start) internal pure returns (bytes memory out) {
        out = new bytes(96);
        assembly ("memory-safe") {
            mcopy(add(out, 32), add(add(from, 32), start), 96)
        }
    }
}
