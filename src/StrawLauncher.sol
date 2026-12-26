// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MinHeapLib} from "solady/utils/MinHeapLib.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {SSTORE2} from "solady/utils/SSTORE2.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {IPortal, IPortalTypes} from "src/flap/IPortal.sol";
import {IStrategy} from "src/flap/IStrategy.sol";
import {LaunchExtensionHelper} from "src/flap/LaunchExtensionHelper.sol";
import {LauncherBase} from "src/flap/LauncherBase.sol";
import {LauncherDescription} from "src/flap/LauncherHelper.sol";
import {BLS} from "src/lib/BLS.sol";
import {Deal} from "src/lib/Deal.sol";
import {Drand} from "src/lib/Drand.sol";
import {OneOfMany} from "src/lib/OneOfMany.sol";

/// @notice What the creator chooses. Everything else is the same for every draw.
struct Config {
    string name;
    string symbol;
    string meta; // metadata CID, handed to the token unchanged
    address quoteToken; // what tickets are paid in; the zero address is BNB
    uint256 ticketPrice;
    uint256 seats; // how many tickets win
    uint256 closesAt; // entries close, unix time
    uint256 claimWindow; // seconds everyone has to show their straw
    uint256 taxBps; // tax on trades in the token's first 30 days, paid to the creator
    address gate; // optional: entrants must hold this token, for example Binance's BABT
}

interface IQuotes {
    function launchQuoteConfig(uint8 kind, address quoteToken) external view returns (bool enabled, uint256 usd);
}

interface IGate {
    function balanceOf(address holder) external view returns (uint256);
}

/// @title StrawLauncher
/// @notice A token launch decided by drawing straws. Anyone can check the draw. Nobody can see who won it.
///
///         1. `enter`: one ticket per wallet, all at one price, each with a fresh public key.
///         2. `draw`: after entries close, a drand beacon nobody could know in advance fixes every straw.
///         3. `claim`: a proof shows that somebody holds the secret of one of the keys, without telling which,
///            and shows that key's one straw. The longest straws shown in time take the seats; all others are
///            refunded. Either goes to a wallet that never entered, and anyone may carry the claim to the
///            chain for a tip.
///         4. `launch`: the winners' money and half of the supply open the pool on Flap. The other half is
///            split evenly between the seats, so every winner pays exactly the opening price.
///         5. `settle`: hands out the tokens and the last refunds, or all the money if the launch never came.
///
///         There is no owner, no pause, no upgrade and no way to pick a winner. Every step after entering can
///         be done by anybody, and every way it can fail ends in a refund.
contract StrawLauncher is LauncherBase, IStrategy {
    using MinHeapLib for MinHeapLib.Heap;
    using SafeTransferLib for address;

    uint256 public constant SUPPLY = 1_000_000_000 ether;
    uint256 public constant POOL_SUPPLY = SUPPLY / 2;
    uint256 public constant SEAT_SUPPLY = SUPPLY - POOL_SUPPLY;

    /// @notice Fewer entrants than this are not a crowd to hide in: the draw is called off.
    uint256 public constant MIN_CROWD = 8;
    /// @notice The most keys a claim hides among. One more would not fit into a contract's code.
    uint256 public constant BOX = 255;
    /// @notice Entries stay open for three days at most. A Binance account token can move to another wallet
    ///         after that, and one person could enter twice.
    uint256 public constant MAX_OPEN = 3 days;
    uint256 public constant MIN_CLAIM_WINDOW = 10 minutes;
    uint256 public constant MAX_CLAIM_WINDOW = 7 days;
    /// @notice Flap takes 1% to 10%. This stops at 5%.
    uint256 public constant MIN_TAX = 100;
    uint256 public constant MAX_TAX = 500;
    /// @notice The beacon is published this long after entries close, so no clock error can overlap the two.
    uint256 public constant BEACON_DELAY = 30 seconds;
    /// @notice How long the draw, and later the launch, may be late before everyone is refunded.
    uint256 public constant GRACE = 1 days;

    enum Stage {
        Open, // entries are open
        Drawing, // closed, waiting for the beacon
        Claiming, // straws are shown, the longest hold the seats
        Ready, // all seats are known, waiting for the launch
        Launched,
        CalledOff // no draw or no launch: refunds only

    }

    struct Entrant {
        bytes32[3] key;
        address wallet;
        bool settled;
    }

    struct Claim {
        bytes32 straw;
        address recipient;
        uint40 time;
        bool seat; // holds a seat; until the window ends, a longer straw can take it over
        bool settled; // has been paid: tokens for a seat, the money for anything else
    }

    /// @notice Paid out of each entrant's deposit to whoever carries their claim to the chain.
    uint256 public immutable tip;
    /// @notice Paid out of each entrant's deposit to the new wallet they claim to, so it can move its tokens.
    uint256 public immutable gasMoney;
    address private immutable _hub;
    address private immutable _factory;

    Config private _config;
    address public creator;
    /// @notice The drand round that decides this draw, fixed at creation.
    uint64 public round;
    /// @notice The beacon's random number. Zero until the draw.
    bytes32 public seed;
    /// @notice Last second in which a straw can take a seat.
    uint256 public claimsEnd;
    address public token;
    address public pool;

    Entrant[] private _entrants;
    Claim[] private _claims;
    mapping(address wallet => bool) public entered;
    mapping(bytes32 keyHash => bool) private _keyTaken;
    mapping(bytes32 straw => bool) public shown;
    /// @notice Each box's keys, stored as contract code the first time somebody needs them.
    mapping(uint256 box => address) private _boxCode;
    /// @dev The straws that hold the seats, the shortest on top: 28 bytes of the straw, then the claim's number.
    MinHeapLib.Heap private _seated;
    bool private _launching;

    event Entered(uint256 indexed number, address indexed wallet);
    event Drawn(uint64 indexed round, bytes32 seed);
    event Claimed(uint256 indexed number, bytes32 straw, address indexed recipient, bool seat);
    event Outdrawn(uint256 indexed number, uint256 indexed by);
    event Launched(address indexed token, address indexed pool, uint256 seats, uint256 raised);
    event Settled(uint256 indexed number, address indexed to, uint256 amount);

    error BadConfig();
    error WrongStage();
    error OneTicketPerWallet();
    error NotAllowed();
    error BadKey();
    error WrongPayment();
    error WrongBeacon();
    error AlreadyClaimed();
    error UseANewWallet();
    error BadBox();

    constructor(address hub, uint256 tip_, uint256 gasMoney_) {
        _hub = hub;
        _factory = msg.sender;
        tip = tip_;
        gasMoney = gasMoney_;
    }

    /// @notice Called once by the factory, in the transaction that creates this draw.
    function initialize(address creator_, Config calldata c) external {
        if (msg.sender != _factory || creator != address(0)) revert NotAllowed();
        (bool enabled,) = IQuotes(_hub).launchQuoteConfig(0, c.quoteToken);
        if (
            !enabled || bytes(c.name).length == 0 || bytes(c.symbol).length == 0 || c.ticketPrice == 0
                || c.ticketPrice > type(uint128).max || c.seats == 0 || c.seats > type(uint32).max
                || c.closesAt <= block.timestamp || c.closesAt > block.timestamp + MAX_OPEN
                || c.claimWindow < MIN_CLAIM_WINDOW || c.claimWindow > MAX_CLAIM_WINDOW || c.taxBps < MIN_TAX
                || c.taxBps > MAX_TAX
        ) revert BadConfig();
        _config = c;
        creator = creator_;
        round = Drand.roundAt(c.closesAt + BEACON_DELAY);
    }

    // ───────────────────────────────────────────── the draw ─────────────────────────────────────────────

    /// @notice Buy the one ticket this wallet can have.
    /// @param key A new public key, made for this ticket only. Its secret is the ticket: keep it.
    function enter(bytes calldata key) external payable {
        if (block.timestamp >= _config.closesAt) revert WrongStage();
        if (entered[msg.sender]) revert OneTicketPerWallet();
        address gate = _config.gate;
        if (gate != address(0) && IGate(gate).balanceOf(msg.sender) == 0) revert NotAllowed();
        // Two tickets with one key would show the same straw, and only one of them could be claimed.
        if (!BLS.isKey(key) || _keyTaken[keccak256(key)]) revert BadKey();

        entered[msg.sender] = true;
        _keyTaken[keccak256(key)] = true;
        emit Entered(_entrants.length, msg.sender);
        _entrants.push(
            Entrant({
                key: [bytes32(key[0:32]), bytes32(key[32:64]), bytes32(key[64:96])],
                wallet: msg.sender,
                settled: false
            })
        );

        address quote = _config.quoteToken;
        uint256 price = _config.ticketPrice;
        if (msg.value != tip + gasMoney + (quote == address(0) ? price : 0)) revert WrongPayment();
        if (quote != address(0)) quote.safeTransferFrom(msg.sender, address(this), price);
    }

    /// @notice Bring the beacon to the chain. Anyone can, and it makes no difference who does.
    /// @param signature drand's signature on `round`, uncompressed: x then y, 48 bytes each.
    function draw(bytes calldata signature) external {
        if (stage() != Stage.Drawing) revert WrongStage();
        if (!Drand.verify(round, signature)) revert WrongBeacon();
        bytes32 seed_ = Drand.randomness(signature);
        seed = seed_;
        claimsEnd = block.timestamp + _config.claimWindow;
        emit Drawn(round, seed_);
    }

    /// @notice Show a straw. Until `claimsEnd` the longest ones take the seats. Too short or too late is a refund,
    ///         paid at once and at any time.
    /// @param box       which box the ticket's key was dealt into
    /// @param recipient the new wallet; the proof is bound to it, so whoever carries the claim cannot change it
    /// @param proof     see OneOfMany; it begins with the key's tag, and the tag's hash is the straw
    function claim(uint256 box, address recipient, bytes calldata proof) external {
        if (seed == 0) revert WrongStage();
        // A refund sent home would show who lost, and with that who won.
        if (recipient == address(0) || entered[recipient]) revert UseANewWallet();
        bytes32 straw = keccak256(proof[:96]);
        if (shown[straw]) revert AlreadyClaimed();
        if (!OneOfMany.verify(SSTORE2.read(deal(box)), scope(), bytes32(bytes20(recipient)), proof)) {
            revert OneOfMany.BadProof();
        }

        shown[straw] = true;
        uint256 number = _claims.length;
        bool seat;
        if (block.timestamp <= claimsEnd) {
            bool full;
            uint256 shortest;
            (seat, full, shortest) = _seated.enqueue(uint256(straw) >> 32 << 32 | number, _config.seats);
            if (full) {
                // Its refund waits for `settle`, so that nobody else's payment can stop this claim.
                _claims[uint32(shortest)].seat = false;
                emit Outdrawn(uint32(shortest), number);
            }
        }
        emit Claimed(number, straw, recipient, seat);
        _claims.push(
            Claim({straw: straw, recipient: recipient, time: uint40(block.timestamp), seat: seat, settled: !seat})
        );
        if (!seat) _pay(recipient, _config.ticketPrice);
        recipient.forceSafeTransferETH(gasMoney);
        msg.sender.forceSafeTransferETH(tip);
    }

    /// @notice Store a box's keys as code, so that each claim reads them for almost nothing. `claim` does it when
    ///         nobody has.
    /// @dev Boxes are dealt from the seed, after entries closed. Nobody could know who would share a box with
    ///      whom, so nobody could surround somebody with tickets of their own.
    function deal(uint256 box) public returns (address code) {
        code = _boxCode[box];
        if (code == address(0)) {
            code = SSTORE2.write(boxKeys(box));
            _boxCode[box] = code;
        }
    }

    // ──────────────────────────────────────────── the launch ────────────────────────────────────────────

    /// @notice Launch the token on Flap. Anyone can, once every seat is known.
    /// @param salt makes the token's address end in 7777, as Flap asks. It changes nothing else.
    function launch(bytes32 salt) external {
        if (stage() != Stage.Ready) revert WrongStage();
        address quote = _config.quoteToken;
        uint256 seats = seatsTaken();
        uint256 raised = seats * _config.ticketPrice;
        if (quote != address(0)) quote.safeApprove(_hub, raised);

        IPortalTypes.CreatorBuyParams memory noBuy;
        _launching = true;
        (address token_, address pool_) = IPortal(_hub).launchTaxTokenV2{value: quote == address(0) ? raised : 0}(
            _launchParams(salt, raised),
            Distribution({
                target: DistributionTarget.EXPLICIT,
                strategy: address(this),
                amount: uint128(SEAT_SUPPLY),
                configData: ""
            }),
            noBuy
        );
        _launching = false;
        token = token_;
        pool = pool_;
        emit Launched(token_, pool_, seats, raised);
    }

    /// @inheritdoc IStrategy
    /// @dev The Portal hands over the seats' half of the supply in the middle of `launch`.
    function initializeDistribution(address token_, uint256 amount, bytes calldata, bytes32)
        external
        override
        onlyHub
    {
        if (!_launching || amount != SEAT_SUPPLY) revert WrongStage();
        token_.safeTransferFrom(msg.sender, address(this), amount);
        emit FlapDistributionInitialized(token_, amount);
    }

    /// @notice Hand out what is owed, for the numbers `from` up to but not including `to`. Anyone can, for anyone.
    ///         A claim that lost its seat to a longer straw gets its money at any time. Seats are served at the
    ///         end: with tokens after the launch, with their money if the launch never came. If there was no draw,
    ///         every entrant gets the whole payment back.
    function settle(uint256 from, uint256 to) external {
        Stage stage_ = stage();
        uint256 price = _config.ticketPrice;

        if (seed == 0) {
            if (stage_ != Stage.CalledOff) revert WrongStage();
            for (uint256 i = from; i < to; ++i) {
                Entrant storage entrant = _entrants[i];
                if (entrant.settled) continue;
                entrant.settled = true;
                address wallet = entrant.wallet;
                emit Settled(i, wallet, price);
                _pay(wallet, price);
                wallet.forceSafeTransferETH(tip + gasMoney);
            }
            return;
        }

        uint256 share = stage_ == Stage.Launched ? SEAT_SUPPLY / seatsTaken() : 0;
        for (uint256 i = from; i < to; ++i) {
            Claim storage c = _claims[i];
            bool seat = c.seat;
            if (c.settled || (seat && stage_ < Stage.Launched)) continue;
            c.settled = true;
            address recipient = c.recipient;
            if (seat && share != 0) {
                emit Settled(i, recipient, share);
                token.safeTransfer(recipient, share);
            } else {
                emit Settled(i, recipient, price);
                _pay(recipient, price);
            }
        }
    }

    // ───────────────────────────────────────────── reading ──────────────────────────────────────────────

    function stage() public view returns (Stage) {
        if (token != address(0)) return Stage.Launched;
        if (block.timestamp < _config.closesAt) return Stage.Open;
        if (seed == 0) {
            bool late = block.timestamp > Drand.timeOf(round) + GRACE;
            return late || _entrants.length < MIN_CROWD ? Stage.CalledOff : Stage.Drawing;
        }
        if (block.timestamp > claimsEnd + GRACE) return Stage.CalledOff;
        // Nobody left to wait for: no need to sit out the window.
        bool complete = block.timestamp > claimsEnd || _claims.length == _entrants.length;
        if (!complete) return Stage.Claiming;
        return seatsTaken() == 0 ? Stage.CalledOff : Stage.Ready;
    }

    function seatsTaken() public view returns (uint256) {
        return _seated.length();
    }

    /// @notice What a tag is made for: this draw, on this chain, with this beacon.
    function scope() public view returns (bytes32) {
        return keccak256(abi.encode("Long Straw", block.chainid, address(this), seed));
    }

    /// @notice How many boxes the entrants are dealt into. Their sizes differ by one key at most.
    function boxes() public view returns (uint256) {
        return (_entrants.length + BOX - 1) / BOX;
    }

    /// @notice The public keys in a box, 96 bytes each: the crowd a claim hides in.
    function boxKeys(uint256 box) public view returns (bytes memory keys) {
        uint256 count = _entrants.length;
        uint256 step = boxes();
        if (seed == 0 || box >= step) revert BadBox();
        uint256 size = (count - box + step - 1) / step;
        keys = new bytes(size * 96);
        for (uint256 i; i < size; ++i) {
            bytes32[3] memory key = _entrants[Deal.at(box + i * step, count, seed)].key;
            assembly ("memory-safe") {
                mcopy(add(add(keys, 32), mul(i, 96)), key, 96)
            }
        }
    }

    function config() external view returns (Config memory) {
        return _config;
    }

    function entrantCount() external view returns (uint256) {
        return _entrants.length;
    }

    function claimCount() external view returns (uint256) {
        return _claims.length;
    }

    function entrants(uint256 from, uint256 to) external view returns (Entrant[] memory list) {
        list = new Entrant[](to - from);
        for (uint256 i = from; i < to; ++i) {
            list[i - from] = _entrants[i];
        }
    }

    function claims(uint256 from, uint256 to) external view returns (Claim[] memory list) {
        list = new Claim[](to - from);
        for (uint256 i = from; i < to; ++i) {
            list[i - from] = _claims[i];
        }
    }

    // ───────────────────────────────────────────── details ──────────────────────────────────────────────

    function _pay(address to, uint256 amount) private {
        address quote = _config.quoteToken;
        if (quote == address(0)) to.forceSafeTransferETH(amount);
        else quote.safeTransfer(to, amount);
    }

    function _launchParams(bytes32 salt, uint256 raised)
        private
        view
        returns (IPortalTypes.CreateTaxTokenParams memory p)
    {
        p.name = _config.name;
        p.symbol = _config.symbol;
        p.meta = _config.meta;
        p.totalSupply = SUPPLY;
        p.salt = salt;
        p.quoteToken = _config.quoteToken;
        p.poolQuote = raised;
        p.poolToken = POOL_SUPPLY;
        p.buyTaxRate = uint16(_config.taxBps);
        p.sellTaxRate = uint16(_config.taxBps);
        p.taxDuration = 30 days;
        p.antiFarmerDuration = 1 days;
        p.feeConfigs = new IPortalTypes.FeeConfig[](1);
        p.feeConfigs[0] = IPortalTypes.FeeConfig({
            feeType: IPortalTypes.FeeSlotType.MARKETING,
            bps: 10_000,
            configData: abi.encode(IPortalTypes.FeeConfigMarket({marketingAddress: creator}))
        });
        p.exemptAddrs = new address[](0);
        (p.extensionID, p.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
    }

    function _getHub() internal view override returns (address) {
        return _hub;
    }

    function _description() internal view override returns (LauncherDescription memory d) {
        d.name = _config.name;
        d.symbol = _config.symbol;
        d.quoteToken = _config.quoteToken;
        d.targetRaise = _config.seats * _config.ticketPrice;
        d.poolTokenRatio = 0.5 ether;
        d.titleEn = "Blind draw";
        d.titleZh = unicode"盲抽发射";
        d.summaryEn =
            "One ticket per wallet, all at one price. After entries close, a public drand beacon fixes the length of every ticket's straw, and the longest win. Winners take their seat from a new wallet with a zero-knowledge proof, so anyone can check the draw and nobody can see who won. Every other ticket is refunded.";
        d.summaryZh =
            unicode"每个钱包一张票，价格相同。报名截止后，公开的 drand 随机信标决定每张票的签长，最长者中签。中签者用零知识证明从新钱包领取名额：任何人都能验证抽签，但没有人能看出谁中签。其余票款全部退回。";
    }
}
