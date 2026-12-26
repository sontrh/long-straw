// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {StrawLauncher} from "src/StrawLauncher.sol";
import {MockPortal} from "test/support/MockPortal.sol";
import {Prover} from "test/support/Prover.sol";
import {Table} from "test/support/Table.sol";

contract Refuser {
    receive() external payable {
        revert("no thanks");
    }
}

/// Every way a draw can fail ends with everybody's money back.
contract RefundsTest is Table {
    function test_tooSmallACrowd() public {
        _fill(7);
        vm.warp(_closing() + 30);
        assertEq(uint8(straw.stage()), uint8(StrawLauncher.Stage.CalledOff));
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.draw(beacon);
        _everyoneIsPaidBack(7);
    }

    function test_theBeaconNeverCame() public {
        _fill(9);
        vm.warp(_closing() + 30 + 1 days);
        assertEq(uint8(straw.stage()), uint8(StrawLauncher.Stage.Drawing));
        vm.warp(block.timestamp + 1);
        assertEq(uint8(straw.stage()), uint8(StrawLauncher.Stage.CalledOff));
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.draw(beacon);
        _everyoneIsPaidBack(9);
    }

    function _everyoneIsPaidBack(uint256 count) internal {
        straw.settle(2, 4);
        straw.settle(0, count);
        straw.settle(0, count); // paid once
        for (uint256 i; i < count; ++i) {
            assertEq(_wallet(i).balance, PRICE + TIP + GAS_MONEY, "the whole payment, tip included");
        }
        assertEq(address(straw).balance, 0);
    }

    /// Flap turned the launch down, for example because the pool would be too small.
    function test_theLaunchNeverCame() public {
        portal.setFloor(type(uint256).max);
        _fill(20);
        _draw();
        for (uint256 i; i < 15; ++i) {
            _claim(i);
        }
        uint256 seats = straw.seatsTaken();
        assertGt(seats, 0);
        vm.warp(straw.claimsEnd() + 1);
        vm.expectRevert(MockPortal.LaunchLiquidityTooLow.selector);
        straw.launch("salt");

        vm.warp(straw.claimsEnd() + 1 days);
        assertEq(uint8(straw.stage()), uint8(StrawLauncher.Stage.Ready));
        vm.warp(block.timestamp + 1);
        assertEq(uint8(straw.stage()), uint8(StrawLauncher.Stage.CalledOff));
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.launch("salt");
        straw.settle(0, 15);
        for (uint256 i; i < 15; ++i) {
            assertEq(_newWallet(i).balance, PRICE + GAS_MONEY);
        }
        // those who slept through all of it
        for (uint256 i = 15; i < 20; ++i) {
            assertFalse(_claim(i), "refund only");
            assertEq(_newWallet(i).balance, PRICE + GAS_MONEY);
        }
        assertEq(address(straw).balance, 0);
    }

    /// Too late for a seat is never too late for the money.
    function test_lateClaimsAreRefunded() public {
        _fill(20);
        _draw();
        // Somebody who would have won: the longest straw of all.
        uint256 long;
        bytes32 longest;
        for (uint256 i; i < 20; ++i) {
            bytes32 length = keccak256(Prover.tag(_secret(i), straw.scope()));
            if (length > longest) (long, longest) = (i, length);
        }
        for (uint256 i; i < 20; ++i) {
            if (i != long) _claim(i);
        }
        vm.warp(straw.claimsEnd() + 1);
        straw.launch("salt");
        straw.settle(0, 19);
        vm.warp(block.timestamp + 365 days);
        assertFalse(_claim(long));
        assertEq(straw.claims(19, 20)[0].straw, longest);
        assertEq(_newWallet(long).balance, PRICE + GAS_MONEY);
        assertEq(address(straw).balance, 0);
    }

    function test_nobodyTookASeat() public {
        _fill(8);
        _draw();
        vm.warp(straw.claimsEnd() + 1);
        assertEq(uint8(straw.stage()), uint8(StrawLauncher.Stage.CalledOff));
        for (uint256 i; i < 8; ++i) {
            _claim(i);
        }
        assertEq(address(straw).balance, 0);
    }

    /// A wallet that refuses BNB cannot stop the others from being paid. It gets the money all the same.
    function test_nobodyCanBlockAPayment() public {
        address refuser = address(new Refuser());
        _fill(3);
        _enterWith(refuser, _publicKey(3));
        vm.warp(_closing() + 1);
        straw.settle(0, 4);
        assertEq(refuser.balance, PRICE + TIP + GAS_MONEY);
        assertEq(_wallet(2).balance, PRICE + TIP + GAS_MONEY);
    }
}
