// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "solady/tokens/ERC20.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {Config, StrawLauncher} from "src/StrawLauncher.sol";
import {Table} from "test/support/Table.sol";

/// Whole draws, from the first ticket to the last token.
contract JourneyTest is Table {
    function test_wholeDrawPaidInBnb() public {
        _play(20);
    }

    function test_wholeDrawPaidInAToken() public {
        Config memory c = _config();
        c.quoteToken = address(usd);
        straw = _create(c);
        _play(20);
    }

    function _play(uint256 count) internal {
        _fill(count);
        assertEq(uint8(straw.stage()), uint8(StrawLauncher.Stage.Open));
        _draw();
        assertEq(straw.seed(), randomness, "the seed is the number drand publishes");

        // Everybody claims, in no particular order.
        for (uint256 i; i < count; ++i) {
            assertEq(uint8(straw.stage()), uint8(StrawLauncher.Stage.Claiming));
            uint256 player = (i * 7 + 3) % count;
            bool seat = _claim(player);
            assertEq(_money(_newWallet(player)), seat ? 0 : PRICE, "too short: refunded at once");
            assertGe(_newWallet(player).balance, GAS_MONEY, "the new wallet can pay for gas");
        }
        _theLongestHoldTheSeats();
        uint256 seats = straw.seatsTaken();
        assertEq(seats, 5, "exactly as many winners as seats");
        assertEq(carrier.balance, count * TIP, "the carrier earned a tip for each claim");

        // Everyone has claimed, so there is nothing to wait for.
        assertEq(uint8(straw.stage()), uint8(StrawLauncher.Stage.Ready));
        straw.launch("salt");
        assertEq(uint8(straw.stage()), uint8(StrawLauncher.Stage.Launched));

        address token = straw.token();
        assertEq(_money(straw.pool()), seats * PRICE, "all the winners' money is in the pool");
        assertEq(ERC20(token).balanceOf(straw.pool()), straw.POOL_SUPPLY());

        straw.settle(3, count);
        straw.settle(0, count); // overlapping calls pay nobody twice
        uint256 share = straw.SEAT_SUPPLY() / seats;
        for (uint256 i; i < count; ++i) {
            StrawLauncher.Claim memory c = straw.claims(i, i + 1)[0];
            assertEq(ERC20(token).balanceOf(c.recipient), c.seat ? share : 0);
            assertEq(_money(c.recipient), c.seat ? 0 : PRICE, "those outdrawn have their money too");
        }
        // What a winner paid for each token is what the pool opens at.
        assertApproxEqRel(PRICE * 1e18 / share, _money(straw.pool()) * 1e18 / straw.POOL_SUPPLY(), 1e10);

        // Nothing is left behind but the dust of the division.
        assertEq(address(straw).balance, 0);
        assertEq(usd.balanceOf(address(straw)), 0);
        assertLt(ERC20(token).balanceOf(address(straw)), seats);
    }

    function _money(address who) internal view returns (uint256) {
        if (straw.config().quoteToken != address(0)) return usd.balanceOf(who);
        return who.balance < GAS_MONEY ? who.balance : who.balance - (who == straw.pool() ? 0 : GAS_MONEY);
    }

    function test_theTokenIsLaunchedAsDescribed() public {
        _fill(9);
        _draw();
        for (uint256 i; i < 9; ++i) {
            _claim(i);
        }
        straw.launch("salt");
        IPortalTypes.CreateTaxTokenParams memory p = portal.lastLaunch();
        assertEq(p.name, "Long Straw");
        assertEq(p.symbol, "STRAW");
        assertEq(p.meta, _config().meta);
        assertEq(p.totalSupply, 1_000_000_000 ether);
        assertEq(p.poolToken, 500_000_000 ether);
        assertEq(p.poolQuote, straw.seatsTaken() * PRICE);
        assertEq(p.buyTaxRate, 100);
        assertEq(p.sellTaxRate, 100);
        assertEq(p.taxDuration, 30 days);
        assertEq(p.creatorBuyQuote, 0, "the creator gets no early buy");
        assertEq(p.feeConfigs.length, 1);
        assertEq(uint8(p.feeConfigs[0].feeType), uint8(IPortalTypes.FeeSlotType.MARKETING));
        assertEq(abi.decode(p.feeConfigs[0].configData, (address)), creator);
        assertEq(abi.decode(p.extensionData, (address)), creator, "Flap shows the person, not this contract");
    }

    function test_whatFlapShowsAboutTheDraw() public view {
        string memory d = portal.lastDescription();
        assertEq(vm.parseJsonString(d, ".name"), "Long Straw", "valid JSON, with the name the creator chose");
        assertEq(vm.parseJsonString(d, ".targetRaise"), "500000000000000000");
        assertEq(vm.parseJsonString(d, ".poolTokenRatio"), "500000000000000000");
        assertEq(vm.parseJsonString(d, ".titleEn"), "Blind draw");
        assertLt(bytes(d).length, 4096, "Flap reads this much at most");
    }

    /// A longer straw takes a seat over. The money of the one who had it is there at once, for anybody to send.
    function test_outdrawn() public {
        Config memory c = _config();
        c.seats = 1;
        straw = _create(c);
        _fill(20);
        _draw();
        uint256 holder;
        uint256 changes;
        assertTrue(_claim(0), "the first straw always has a seat for a while");
        for (uint256 i = 1; i < 12; ++i) {
            if (!_claim(i)) continue;
            ++changes;
            StrawLauncher.Claim memory old = straw.claims(holder, holder + 1)[0];
            assertFalse(old.seat);
            assertFalse(old.settled);
            assertGt(uint256(straw.claims(i, i + 1)[0].straw), uint256(old.straw));
            straw.settle(0, straw.claimCount());
            assertEq(old.recipient.balance, PRICE + GAS_MONEY);
            assertFalse(straw.claims(i, i + 1)[0].settled, "the seat itself has to wait");
            holder = i;
        }
        assertGt(changes, 0);
        assertEq(address(straw).balance, 9 * (PRICE) + 8 * (TIP + GAS_MONEY));
    }

    /// Fewer entrants than seats: everybody wins.
    function test_thereMayBeSeatsForAll() public {
        Config memory c = _config();
        c.seats = 50;
        straw = _create(c);
        _fill(8);
        _draw();
        for (uint256 i; i < 8; ++i) {
            assertTrue(_claim(i));
        }
        straw.launch("salt");
        straw.settle(0, 8);
        assertEq(ERC20(straw.token()).balanceOf(_newWallet(3)), straw.SEAT_SUPPLY() / 8);
    }

    /// Two draws run side by side and do not touch each other's money.
    function test_drawsAreSeparate() public {
        StrawLauncher first = straw;
        StrawLauncher second = _create(_config());
        assertEq(factory.count(), 2);
        assertEq(factory.launchers(0, 2)[1], address(second));
        _fill(8);
        straw = second;
        for (uint256 i; i < 8; ++i) {
            // the same people, the same tickets
            _enter(i);
        }
        _draw();
        straw = first;
        straw.draw(beacon);
        (uint256 box, bytes memory proof) = _proof(2, _newWallet(2));
        vm.expectRevert();
        second.claim(box, _newWallet(2), proof);
        first.claim(box, _newWallet(2), proof);
        assertNotEq(first.scope(), second.scope());
    }
}
