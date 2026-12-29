// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {stdJson} from "forge-std/StdJson.sol";
import {ERC20} from "solady/tokens/ERC20.sol";
import {StrawFactory} from "src/StrawFactory.sol";
import {Config, StrawLauncher} from "src/StrawLauncher.sol";
import {IPortal} from "src/flap/IPortal.sol";
import {LaunchVaultAddresses} from "src/flap/LaunchVaultAddresses.sol";
import {LiveChain} from "test/support/LiveChain.sol";
import {MockPortal, MockToken} from "test/support/MockPortal.sol";
import {Table} from "test/support/Table.sol";

interface IRouter {
    function swapExactTokensForTokensSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external;
}

/// The whole draw against Flap's real Pool Launch Portal on BNB Testnet. Nothing of Flap's is a mock here.
/// Needs BSC_TESTNET_RPC_URL; skipped without it.
contract FlapForkTest is Table, LiveChain {
    using stdJson for string;

    address constant TEST_USD = 0x190C989D5665a0e404B444b53CAE9AbCfb600157;
    address constant ROUTER = 0xc9D63ddCB9549578057EAB6A83a543DdFEE2b8c3;
    address constant TOKEN_IMPL = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;

    function setUp() public override {
        string memory url = vm.envOr("BSC_TESTNET_RPC_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true);
            return;
        }
        copy(url);
        string memory json = vm.readFile("test/fixtures/beacons.json");
        round = uint64(json.readUint(".beacons[0].round"));
        beacon = json.readBytes(".beacons[0].signature");
        randomness = json.readBytes32(".beacons[0].randomness");
        // Back to the day before the fixture's beacon, so that a real one can decide.
        vm.warp(_closing() - 1 days);

        portal = MockPortal(LaunchVaultAddresses.hub()); // the real Portal; only its real functions are called
        factory = new StrawFactory(address(portal), TIP, GAS_MONEY);
        usd = MockToken(TEST_USD);
    }

    function test_aDrawPaidInTestDollarsLaunchesOnFlap() public {
        Config memory c = _config();
        c.quoteToken = TEST_USD;
        c.ticketPrice = 400 ether;
        c.seats = 10;
        _launchFor(c, 24);

        // A winner's new wallet can trade from its first minute, with the gas money that came along.
        address token = straw.token();
        address winner;
        for (uint256 i; winner == address(0); ++i) {
            if (straw.claims(i, i + 1)[0].seat) winner = straw.claims(i, i + 1)[0].recipient;
        }
        uint256 share = ERC20(token).balanceOf(winner);
        assertEq(share, straw.SEAT_SUPPLY() / straw.seatsTaken());
        address[] memory path = new address[](2);
        (path[0], path[1]) = (token, TEST_USD);
        vm.startPrank(winner);
        ERC20(token).approve(ROUTER, share);
        IRouter(ROUTER).swapExactTokensForTokensSupportingFeeOnTransferTokens(
            share / 10, 0, path, winner, block.timestamp + 60
        );
        vm.stopPrank();
        emit log_named_decimal_uint("a tenth of a 400 dollar seat sold for", usd.balanceOf(winner), 18);
        assertGt(usd.balanceOf(winner), 35 ether);
        assertLt(usd.balanceOf(winner), 40 ether);
    }

    function test_aDrawPaidInBnbLaunchesOnFlap() public {
        Config memory c = _config();
        c.ticketPrice = 1 ether;
        c.seats = 8;
        c.taxBps = 500;
        _launchFor(c, 16);
    }

    function test_flapTurnsDownASmallPoolAndMoneyComesBack() public {
        Config memory c = _config();
        c.ticketPrice = 0.001 ether;
        straw = _create(c);
        _enterAll(12);
        _draw();
        for (uint256 i; i < 12; ++i) {
            _claim(i);
        }
        bytes32 salt = _mineSalt();
        vm.expectPartialRevert(bytes4(keccak256("LaunchLiquidityTooLow(uint256,uint256)")));
        straw.launch(salt);
        vm.warp(straw.claimsEnd() + 1 days + 1);
        straw.settle(0, 12);
        assertEq(address(straw).balance, 0);
    }

    function _launchFor(Config memory c, uint256 count) internal {
        straw = _create(c);
        assertEq(IPortal(address(portal)).getLauncher(address(straw)).launcherFactory, address(factory));
        _enterAll(count);
        _draw();
        for (uint256 i; i < count; ++i) {
            _claim(i);
        }
        uint256 before = gasleft();
        bytes32 salt = _mineSalt();
        emit log_named_uint("gas to mine a salt", before - gasleft());
        before = gasleft();
        straw.launch(salt);
        emit log_named_uint("gas to launch", before - gasleft());
        address token = straw.token();
        assertEq(uint16(uint160(token)), 0x7777);
        assertEq(ERC20(token).name(), "Long Straw");
        assertEq(ERC20(token).balanceOf(straw.pool()), straw.POOL_SUPPLY());
        before = gasleft();
        straw.settle(0, count);
        emit log_named_uint("gas to hand out the seats", before - gasleft());
        assertLt(ERC20(token).balanceOf(address(straw)), count);
        assertEq(address(straw).balance, 0);
        assertEq(usd.balanceOf(address(straw)), 0);
    }

    function _enterAll(uint256 count) internal {
        uint256 price = straw.config().ticketPrice;
        address quote = straw.config().quoteToken;
        for (uint256 i; i < count; ++i) {
            uint256 value = TIP + GAS_MONEY + (quote == address(0) ? price : 0);
            bytes memory key = _publicKey(i);
            vm.deal(_wallet(i), value);
            vm.startPrank(_wallet(i));
            if (quote != address(0)) {
                usd.mint(_wallet(i), price);
                usd.approve(address(straw), price);
            }
            straw.enter{value: value}(key);
            vm.stopPrank();
        }
    }

    /// @dev Flap wants the token's address to end in 7777: CREATE2 of a minimal proxy, made by the Portal.
    function _mineSalt() internal view returns (bytes32 salt) {
        bytes32 codeHash = keccak256(
            abi.encodePacked(
                hex"3d602d80600a3d3981f3363d3d373d3d3d363d73", TOKEN_IMPL, hex"5af43d82803e903d91602b57fd5bf3"
            )
        );
        bytes memory input = abi.encodePacked(bytes1(0xff), address(portal), bytes32(0), codeHash);
        uint256 start = uint256(keccak256(abi.encode(address(straw))));
        assembly ("memory-safe") {
            let at := add(input, 53)
            for { salt := start } 1 { salt := add(salt, 1) } {
                mstore(at, salt)
                if eq(and(keccak256(add(input, 32), 85), 0xffff), 0x7777) { break }
            }
        }
    }
}
