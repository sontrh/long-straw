// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Config, StrawLauncher} from "src/StrawLauncher.sol";
import {Table} from "test/support/Table.sol";

abstract contract Money is Table {
    bool internal immutable inToken;
    bool internal immutable launches;

    constructor(bool inToken_, bool launches_) {
        inToken = inToken_;
        launches = launches_;
    }

    /// However many enter, whoever claims, whenever they do and however it ends: the contract always holds what
    /// it owes, and owes nothing at the end.
    function testFuzz_moneyIsNeverLost(uint8 size, uint8 seats, uint256 who) public {
        uint256 count = bound(size, 8, 24);
        Config memory c = _config();
        c.seats = bound(seats, 1, 30);
        if (inToken) c.quoteToken = address(usd);
        straw = _create(c);
        _fill(count);
        _draw();
        if (!launches) portal.setFloor(type(uint256).max);

        uint256 claimed;
        for (uint256 i; i < count; ++i) {
            if ((who >> i) & 1 == 0) continue;
            _claim(i);
            ++claimed;
            _holdsWhatItOwes(count - claimed);
            // now and then, somebody sends the outdrawn their money
            if ((who >> 32 >> i) & 3 == 0) {
                straw.settle(0, claimed);
                _holdsWhatItOwes(count - claimed);
            }
        }
        vm.warp(straw.claimsEnd() + 1);
        if (launches && straw.seatsTaken() > 0) {
            straw.launch("salt");
            _holdsWhatItOwes(count - claimed);
        }
        vm.warp(block.timestamp + 1 days);
        straw.settle(0, claimed);
        _holdsWhatItOwes(count - claimed);
        for (uint256 i; i < count; ++i) {
            if ((who >> i) & 1 == 0) _claim(i);
        }
        _holdsWhatItOwes(0);
        for (uint256 i; i < count; ++i) {
            assertTrue(straw.claims(i, i + 1)[0].settled, "nobody is forgotten");
        }
    }

    function _holdsWhatItOwes(uint256 unclaimed) internal view {
        uint256 deposits = unclaimed * (TIP + GAS_MONEY);
        uint256 tickets = unclaimed * PRICE;
        StrawLauncher.Claim[] memory list = straw.claims(0, straw.claimCount());
        for (uint256 i; i < list.length; ++i) {
            // after the launch, the seats' money is in the pool
            if (!list[i].settled && !(list[i].seat && straw.token() != address(0))) tickets += PRICE;
        }
        assertEq(address(straw).balance, deposits + (inToken ? 0 : tickets));
        assertEq(usd.balanceOf(address(straw)), inToken ? tickets : 0);
    }
}

// Four contracts, so that they run at the same time.

/// forge-config: default.fuzz.runs = 12
contract BnbLaunchedTest is Money(false, true) {}

/// forge-config: default.fuzz.runs = 12
contract BnbCalledOffTest is Money(false, false) {}

/// forge-config: default.fuzz.runs = 12
contract TokenLaunchedTest is Money(true, true) {}

/// forge-config: default.fuzz.runs = 12
contract TokenCalledOffTest is Money(true, false) {}
