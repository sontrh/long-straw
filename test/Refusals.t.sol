// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {StrawFactory} from "src/StrawFactory.sol";
import {Config, StrawLauncher} from "src/StrawLauncher.sol";
import {LauncherBase} from "src/flap/LauncherBase.sol";
import {LauncherFactoryBase} from "src/flap/LauncherFactoryBase.sol";
import {LaunchVaultAddresses} from "src/flap/LaunchVaultAddresses.sol";
import {OneOfMany} from "src/lib/OneOfMany.sol";
import {MockPortal, MockToken} from "test/support/MockPortal.sol";
import {Prover} from "test/support/Prover.sol";
import {Table} from "test/support/Table.sol";

/// What must not work.
contract RefusalsTest is Table {
    bytes constant INFINITY =
        hex"000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

    // ── creating ──

    function test_badTermsAreRefused() public {
        for (uint256 i; i < 12; ++i) {
            Config memory c = _config();
            if (i == 0) c.name = "";
            if (i == 1) c.symbol = "";
            if (i == 2) c.ticketPrice = 0;
            if (i == 3) c.seats = 0;
            if (i == 4) c.closesAt = block.timestamp;
            if (i == 5) c.closesAt = block.timestamp + 3 days + 1;
            if (i == 6) c.claimWindow = 10 minutes - 1;
            if (i == 7) c.claimWindow = 7 days + 1;
            if (i == 8) c.taxBps = 501;
            if (i == 9) c.quoteToken = address(0xdead);
            if (i == 10) c.ticketPrice = 1 << 128;
            if (i == 11) c.taxBps = 99;
            vm.expectRevert(StrawLauncher.BadConfig.selector);
            portal.newLauncher(address(factory), abi.encode(c));
        }
    }

    function test_onlyThePortalCreates() public {
        vm.expectRevert(abi.encodeWithSelector(LauncherFactoryBase.NotHub.selector, address(this)));
        factory.newLauncher(address(this), abi.encode(_config()));
        vm.expectRevert(StrawFactory.NoFeeNeeded.selector);
        portal.newLauncher{value: 1}(address(factory), abi.encode(_config()));
    }

    function test_nobodyCanReplaceTheRules() public {
        vm.expectRevert(StrawLauncher.NotAllowed.selector);
        straw.initialize(address(this), _config());
        StrawLauncher original = StrawLauncher(factory.implementation());
        vm.expectRevert(StrawLauncher.NotAllowed.selector);
        original.initialize(address(this), _config());
        vm.prank(LaunchVaultAddresses.guardian());
        vm.expectRevert(StrawFactory.Immutable.selector);
        factory.upgradeVaultImplementation(address(this));
    }

    // ── entering ──

    function test_oneTicketPerWallet() public {
        _enter(0);
        bytes memory key = _publicKey(1);
        vm.expectRevert(StrawLauncher.OneTicketPerWallet.selector);
        vm.prank(_wallet(0));
        straw.enter{value: 0}(key);
    }

    function test_theExactPriceOnly() public {
        bytes memory key = _publicKey(1);
        uint256 due = PRICE + TIP + GAS_MONEY;
        vm.deal(address(this), 1 ether);
        vm.expectRevert(StrawLauncher.WrongPayment.selector);
        straw.enter{value: due - 1}(key);
        vm.expectRevert(StrawLauncher.WrongPayment.selector);
        straw.enter{value: due + 1}(key);
        straw.enter{value: due}(key);
    }

    function test_ticketsPaidInATokenNeedTheToken() public {
        Config memory c = _config();
        c.quoteToken = address(usd);
        straw = _create(c);
        bytes memory key = _publicKey(1);
        vm.deal(address(this), 1 ether);
        vm.expectRevert(SafeTransferLib.TransferFromFailed.selector);
        straw.enter{value: TIP + GAS_MONEY}(key);
        vm.expectRevert(StrawLauncher.WrongPayment.selector);
        straw.enter{value: PRICE + TIP + GAS_MONEY}(key);
    }

    function test_entriesClose() public {
        bytes memory key = _publicKey(1);
        vm.warp(_closing());
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.enter(key);
    }

    /// A key that cannot be proven would poison everybody else's box, so it never gets in.
    function test_onlyRealKeys() public {
        bytes memory key = _publicKey(1);
        bytes memory offCurve = bytes.concat(key);
        offCurve[95] ^= 0x01;
        // on the curve, outside the group everything happens in: x = 4 has a square root, and the wrong order
        bytes memory wrongGroup =
            hex"000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000004"
            hex"0a989badd40d6212b33cffc3f3763e9bc760f988c9926b26da9dd85e928483446346b8ed00e1de5d5ea93e354abe706c";
        bytes[5] memory bad = [offCurve, wrongGroup, INFINITY, bytes.concat(key, hex"00"), bytes("")];
        for (uint256 i; i < 5; ++i) {
            uint256 before = gasleft();
            vm.expectRevert(StrawLauncher.BadKey.selector);
            straw.enter(bad[i]);
            assertLt(before - gasleft(), 200_000, "a refusal is cheap");
        }
        _enter(1);
        vm.expectRevert(StrawLauncher.BadKey.selector); // somebody has this one already
        straw.enter(key);
    }

    function test_aGateLetsOnlyHoldersIn() public {
        MockToken pass = new MockToken("pass", "PASS", _wallet(0), 1);
        Config memory c = _config();
        c.gate = address(pass);
        straw = _create(c);
        _enter(0);
        bytes memory key = _publicKey(1);
        vm.expectRevert(StrawLauncher.NotAllowed.selector);
        straw.enter(key);
    }

    // ── drawing ──

    function test_noDrawWhileEntriesAreOpen() public {
        _fill(8);
        vm.warp(_closing() - 1);
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.draw(beacon);
    }

    function test_onlyTheBeaconPromisedAtTheStart() public {
        _fill(8);
        vm.warp(_closing() + 30);
        assertEq(straw.round(), round);
        vm.expectRevert(StrawLauncher.WrongBeacon.selector);
        straw.draw(otherBeacon);
        vm.expectRevert(StrawLauncher.WrongBeacon.selector);
        straw.draw("");
        straw.draw(beacon);
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.draw(beacon);
    }

    // ── claiming ──

    function test_noClaimBeforeTheDraw() public {
        _fill(8);
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.claim(0, _newWallet(0), new bytes(1152));
    }

    function test_oneStrawPerTicket() public {
        _fill(8);
        _draw();
        _claim(0);
        // a second proof from the same ticket, for another wallet, shows the same straw
        (uint256 box, bytes memory again) = _proof(0, _newWallet(100));
        vm.expectRevert(StrawLauncher.AlreadyClaimed.selector);
        straw.claim(box, _newWallet(100), again);
    }

    function test_theCarrierCannotTakeTheClaim() public {
        _fill(8);
        _draw();
        (uint256 box, bytes memory proof) = _proof(0, _newWallet(0));
        vm.expectRevert(OneOfMany.BadProof.selector);
        straw.claim(box, carrier, proof);
    }

    /// A refund sent home would tell everybody who lost.
    function test_claimsGoToNewWalletsOnly() public {
        _fill(8);
        _draw();
        (uint256 box, bytes memory proof) = _proof(0, _wallet(0));
        vm.expectRevert(StrawLauncher.UseANewWallet.selector);
        straw.claim(box, _wallet(0), proof);
        (box, proof) = _proof(0, _wallet(5));
        vm.expectRevert(StrawLauncher.UseANewWallet.selector);
        straw.claim(box, _wallet(5), proof);
        vm.expectRevert(StrawLauncher.UseANewWallet.selector);
        straw.claim(box, address(0), proof);
    }

    function test_strangersCannotClaim() public {
        _fill(8);
        _draw();
        bytes memory proof = Prover.prove(
            straw.boxKeys(0),
            straw.scope(),
            bytes32(bytes20(_newWallet(9))),
            Prover.Witness({index: 0, secret: _secret(9), entropy: 1})
        );
        vm.expectRevert(OneOfMany.BadProof.selector);
        straw.claim(0, _newWallet(9), proof);
        vm.expectRevert(StrawLauncher.BadBox.selector);
        straw.claim(1, _newWallet(9), proof);
    }

    // ── launching ──

    function test_noLaunchWhileSeatsCanStillBeTaken() public {
        _fill(20);
        _draw();
        uint256 i;
        while (!_claim(i)) ++i;
        vm.warp(straw.claimsEnd());
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.launch("salt");
        vm.warp(straw.claimsEnd() + 1);
        straw.launch("salt");
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.launch("another");
    }

    function test_onlyThePortalHandsOverTokens() public {
        vm.expectRevert(abi.encodeWithSelector(LauncherBase.NotHub.selector, address(this)));
        straw.initializeDistribution(address(usd), 1, "", 0);
        vm.prank(address(portal));
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.initializeDistribution(address(usd), 1, "", 0);
    }

    function test_nothingToSettleBeforeTheEnd() public {
        _fill(8);
        vm.expectRevert(StrawLauncher.WrongStage.selector);
        straw.settle(0, 8);
        _draw();
        assertTrue(_claim(0));
        straw.settle(0, 1);
        assertFalse(straw.claims(0, 1)[0].settled);
        assertEq(_newWallet(0).balance, GAS_MONEY);
    }

    function test_noStrayMoney() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(straw).call{value: 1}("");
        assertFalse(ok);
    }
}
