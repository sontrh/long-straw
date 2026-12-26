// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "solady/tokens/ERC20.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {ILauncherDescription, ILauncherFactory} from "src/flap/ILauncher.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {IStrategy} from "src/flap/IStrategy.sol";

contract MockToken is ERC20 {
    string private _name;
    string private _symbol;

    constructor(string memory name_, string memory symbol_, address to, uint256 supply) {
        (_name, _symbol) = (name_, symbol_);
        _mint(to, supply);
    }

    function name() public view override returns (string memory) {
        return _name;
    }

    function symbol() public view override returns (string memory) {
        return _symbol;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice The part of Flap's Portal a launcher touches, with the same checks, for tests and for the practice
///         round in the browser. test/fork runs against the real one.
contract MockPortal {
    using SafeTransferLib for address;

    mapping(address quote => bool) public enabled;
    mapping(address launcher => address) public factoryOf;
    mapping(address launcher => bool) public launched;
    string public lastDescription;
    IPortalTypes.CreateTaxTokenParams private _last;
    uint256 public floor;

    error LaunchLiquidityTooLow();

    constructor() {
        enabled[address(0)] = true;
    }

    function enable(address quote) external {
        enabled[quote] = true;
    }

    function setFloor(uint256 floor_) external {
        floor = floor_;
    }

    function lastLaunch() external view returns (IPortalTypes.CreateTaxTokenParams memory) {
        return _last;
    }

    function launchQuoteConfig(uint8 kind, address quote) external view returns (bool, uint256) {
        return (kind == 0 && enabled[quote], 1 ether);
    }

    function newLauncher(address factory, bytes calldata data) external payable returns (address launcher) {
        launcher = ILauncherFactory(factory).newLauncher{value: msg.value}(msg.sender, data);
        require(launcher.code.length > 0 && factoryOf[launcher] == address(0), "launcher");
        factoryOf[launcher] = factory;
        lastDescription = ILauncherDescription(launcher).description();
    }

    function launchTaxTokenV2(
        IPortalTypes.CreateTaxTokenParams calldata p,
        Distribution calldata d,
        IPortalTypes.CreatorBuyParams calldata
    ) external payable returns (address token, address pool) {
        require(factoryOf[msg.sender] != address(0) && !launched[msg.sender], "caller");
        launched[msg.sender] = true;
        require(msg.value == (p.quoteToken == address(0) ? p.poolQuote : 0), "value");
        require(p.poolToken + d.amount == p.totalSupply && d.target == DistributionTarget.EXPLICIT, "supply");
        if (p.poolQuote < floor) revert LaunchLiquidityTooLow();
        _last = p;

        pool = address(new MockToken("pool", "LP", address(this), 1));
        token = address(new MockToken{salt: p.salt}(p.name, p.symbol, address(this), p.totalSupply));
        if (p.quoteToken == address(0)) pool.forceSafeTransferETH(msg.value);
        else p.quoteToken.safeTransferFrom(msg.sender, pool, p.poolQuote);
        token.safeTransfer(pool, p.poolToken);
        token.safeApprove(d.strategy, d.amount);
        IStrategy(d.strategy).initializeDistribution(token, d.amount, d.configData, p.salt);
        require(ERC20(token).allowance(address(this), d.strategy) == 0, "not pulled");
    }
}
