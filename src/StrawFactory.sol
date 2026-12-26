// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {LibClone} from "solady/utils/LibClone.sol";
import {FieldDescriptor, LauncherDataSchema} from "src/flap/IVaultSchemas.sol";
import {LauncherFactoryBase} from "src/flap/LauncherFactoryBase.sol";
import {Config, StrawLauncher} from "src/StrawLauncher.sol";

/// @title StrawFactory
/// @notice Makes one StrawLauncher for each `Portal.newLauncher(factory, abi.encode(Config))`. They are plain
///         clones of one fixed contract: nobody, Flap included, can change a draw that is running.
contract StrawFactory is LauncherFactoryBase {
    address public immutable implementation;
    address private immutable _hub;
    address[] private _launchers;

    error NoFeeNeeded();
    error Immutable();

    constructor(address hub, uint256 tip, uint256 gasMoney) {
        _hub = hub;
        implementation = address(new StrawLauncher(hub, tip, gasMoney));
    }

    function _getHub() internal view override returns (address) {
        return _hub;
    }

    /// @inheritdoc LauncherFactoryBase
    function _newLauncher(address creator, bytes calldata data) internal override returns (address launcher) {
        if (msg.value != 0) revert NoFeeNeeded();
        launcher = LibClone.clone(implementation);
        StrawLauncher(launcher).initialize(creator, abi.decode(data, (Config)));
        _launchers.push(launcher);
    }

    /// @inheritdoc LauncherFactoryBase
    function upgradeVaultImplementation(address) external view override onlyGuardian {
        revert Immutable();
    }

    function count() external view returns (uint256) {
        return _launchers.length;
    }

    function launchers(uint256 from, uint256 to) external view returns (address[] memory list) {
        list = new address[](to - from);
        for (uint256 i = from; i < to; ++i) {
            list[i - from] = _launchers[i];
        }
    }

    /// @inheritdoc LauncherFactoryBase
    function launcherDataSchema() external pure override returns (LauncherDataSchema memory schema) {
        schema.description =
            "Blind draw: one ticket per wallet at one price, a public random draw, and winners nobody can identify. The winners' money and half of the supply open the pool; the winners share the other half. All other tickets are refunded.";
        FieldDescriptor[] memory f = new FieldDescriptor[](10);
        f[0] = FieldDescriptor("name", "string", "Token name", 0);
        f[1] = FieldDescriptor("symbol", "string", "Token symbol", 0);
        f[2] = FieldDescriptor("meta", "metadata", "Token details", 0);
        f[3] = FieldDescriptor("quoteToken", "address", "Tickets are paid in this token (zero address: BNB)", 0);
        f[4] = FieldDescriptor("ticketPrice", "uint256", "Ticket price", 18);
        f[5] = FieldDescriptor("seats", "uint256", "Seats: how many tickets win", 0);
        f[6] = FieldDescriptor("closesAt", "time", "Entries close (at most 3 days from now)", 0);
        f[7] = FieldDescriptor("claimWindow", "uint256", "Seconds everyone has to show their straw (600 to 604800)", 0);
        f[8] = FieldDescriptor(
            "taxBps", "uint256", "Trading tax to you for 30 days, in 1/100 of a percent (100 to 500)", 0
        );
        f[9] = FieldDescriptor("gate", "address", "Token an entrant must hold (zero address: open to all)", 0);
        schema.fields = f;
    }
}
