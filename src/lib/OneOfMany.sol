// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {BLS} from "./BLS.sol";

/// @title One of many, and only once
/// @notice Checks a proof that says: "I hold the secret of one of these keys, and this is that key's tag for
///         this scope." It does not say which key. One key always makes the same tag for the same scope, so
///         using it twice shows.
///
/// @dev A one-out-of-many proof (Groth and Kohlweiss 2015, base-n digits as in Bootle et al. 2015), tied to a
///      tag in the way of Triptych (Noether and Goodell 2020). It needs no trusted setup and no circuit, only
///      the discrete logarithm problem in G1 (and DDH there, which keeps a tag from pointing at its key).
///
///      The ring holds keys M_0..M_(count-1); places up to 4^m are filled with the last key. For the hidden
///      index l, written in base 4, the prover commits to a mask a and to the digits s (one 1 in each row):
///        A = Com(a), B = Com(s), C = Com(a(1-2s)), D = Com(-a^2)
///        X_j = sum_i p_ij M_i + rho_j G and Y_j = rho_j H, where p_ij is the coefficient of x^j in
///        prod_j (s_j,i_j x + a_j,i_j)
///      and answers the challenge x with f = s x + a, zA, zC and z = secret x^m - sum_j rho_j x^j. Then
///        (1) A + x B                                        = Com(f; zA)
///        (2) x C + D                                        = Com(f(x-f); zC)
///        (3) sum_i (prod_j f_j,i_j) M_i - sum_j x^j X_j     = z G
///        (4) x^m tag - sum_j x^j Y_j                        = z H
///      (1) and (2) force one digit per row, (3) proves the secret of M_l, (4) proves tag = secret H. All four
///      are checked at once: weighted with powers of a second hash, they must add up to zero.
library OneOfMany {
    uint256 internal constant MAX_KEYS = 256;
    uint256 private constant Q = BLS.Q;

    bytes32 private constant DOMAIN = keccak256("Long Straw one-of-many v1");
    bytes private constant SCOPE_TAG = "LONG-STRAW-V1-SCOPE-WITH-BLS12381G1_XMD:SHA-256_SSWU_RO_";

    /// @dev The generator G, then sixteen points for the digits: the hashes of 0 to 15 under
    ///      "LONG-STRAW-V1-MATRIX-WITH-BLS12381G1_XMD:SHA-256_SSWU_RO_". A test derives them again.
    bytes internal constant BASES =
        hex"17f1d3a73197d7942695638c4fa9ac0fc3688c4f9774b905a14e3a3f171bac586c55e83ff97a1aeffb3af00adb22c6bb08b3f481e3aaa0f1a09e30ed741d8ae4fcf5e095d5d00af600db18cb2c04b3edd03cc744a2888ae40caa232946c5e7e1"
        hex"05ebc11f2b082e0ce7604e6e26b50c7b3e34ff1f829531fe01e244a27c1438fc040df6a587d398f579bf5332e7df2954054be19bd5bd16e0cf1091c55f047b505fe2ca9c0539203b8bb762a1c96805e7c893d0079d0e5d71ecaf0d7f0c57fd84"
        hex"083ef5dc789b554a8e318f3f46d3cc741c22666ed677dc9e58af8b6b8858be58379e423ca1c59f34ed39e839ec9a42d300ac56aae2030f330cf514a0046eae9432010ea174b8a50e50dbfa2fad223d08f2d85996bcd87180852274eb91b6bc63"
        hex"003132df9e154c0780ae7e6f01bbc50bb2ee1eb86f4b9dc8088a47c7b7e675bee1c4144e792a4953fa85edcaf2fe97500d96db520c64ad8d58b416a9ff4b0c6bb22fae87e2cf2c9f43c44dcef51cbf9c591584a29859a8a93d0cd971aa2f26d0"
        hex"1917ac57c20f77a7366cac6d53b7b9cdc6fe569450bd7ce08a3cf0b4202248df6a63d3f2c7c67e9972c388de7e7e8a5816e11707eef203899a110c4aa801026b81c69458e7c1eadfaf74c7f2f9d2647c14d84e7fe3d796d7da2579f9b2bddefe"
        hex"0f259b75aa1dde619c780d6d2dd9fbb23d82090157e9efc1606d33d30feff1fe16336ca28cde51ffa97ffdb3b871205f198ed6f5774baf15165186f24e0031951619f6583a9db88acebaf3bde1e6882beb26571a547753d7f817ca77f69bfd78"
        hex"0b73528fc573835e88c6d193c837a279766f54596979c7695800036777fbfbb43a36fe22fbd2935a0f12820d7745970610a169511820fa187af4234ed48d61f0f7b7f776c4ade05d2a84dbe82c9d42a0c927d2a3cde999e79f424c3b22ade7bf"
        hex"144445ffe3ee12d721a424c4355524035fb94e95859b8e6a08c5ea8d5dcb914510213cb0f54f59086ce05c9832b440e502baaf9aa3546b440a0d46ae71259fdb6752ea8acba08d8b6b2bbfea3dfb752b227bb250b3727bba1400d5709018f7b8"
        hex"031222bc73cfbc6b25e90f621b2ae097ae32e788a0627d76bfcbcc86bd03040bc2364e478ae226c9fe30e4853e27fb1a06492e9d87b24584b78a3fb1682b52d872f736a8db1e41d1d950523e7717df52e8e1bea005ab6c06e36dfdb5d568e9c0"
        hex"0f4ca1bd05a0639db51a016c9b4d2be1a8a4864b396c5376b86178c4fecabd0b7938b528deb2897c44e37104a52e557608ef7d1ad68eab8ae3bdd8b70507816f93d361a0ec6ef1d07b1c84e097c5722ac200bd740e42eb7d65928980863150e9"
        hex"135ba6cde57797870d21361fa2f86b36fdb75f5e62d6d07f0e4221c9ad8c9cb066269e44619c3bdfdd56f660de6426090d741972158ddc603a4ac494d3ff1ffb0a027ad649714d7ee9c5ff02b6692db15fe34a1d1e0de9175d2a1e8beee9260a"
        hex"0ba32a4d80042b099e55a5af0b341730017fb13f4503cbc98c8629a99c9d1ab3c08fd639ac225ff4b6cbfad177c42a38000991b971241e33da1552b84d80ad996f0f92d05ff1757f9d7e87f7f321150046562948e0740ffdd8e045defeb8fc75"
        hex"1773b75c9af2f3078ead6ba8a8cec01f2d0763a6a90370c50d0a4a19aa18ac0dd91a7dd42fe6e3f29f8b1f5bcdc553f110af25f70a5c60a115e1f2986a655c87838afee3a32e1761cb3da9867827da2bff42bd176daa6db2eee17529edfb870a"
        hex"02256955638c0f7385490e477d3c9c0c5f1799c8c8106b257ecc87981feeab2152f6fea8bfa667c0d4f6ac53833127f403ab2f6f618790cacb38c000ff281eeb4de9c6ef98cdafe9e58ce34f3d1fb2ce77c8416edfd872db56102bb52df85d9f"
        hex"11c44b8dfded0a6f0aa6686ecf9bd23d23bb22c24550c31c7402a9b3f72ebd72058befe7578566abaa18117683baf57404830a01c93c8394208d4efa909166fff7e8f37b81e6e2b57cc2832b511b380a8dcddf071e1680e2d8b86d233b6e3f91"
        hex"0cebcffc5ac566896b6d4971c1954776eb647ae576b5a35597cddbd945a3045fdee8001956ba9b524519cdd97e2977610e879509f73e5c21f3726f424069c780e8d8d6daef16d3a6f4be6add31ba0e09a99cc3832f2ac0bd54d4cb80aab9c219"
        hex"1753d76e88e124ee37599aee830f34be620570e241990a4b9d6fc2b08828976511d36ab22a5276c353ef61f18e54da4813b5f8e5ff0ffc695c3454cdefb9c0093c5b3b86c60cb8b46443b7f54e71e0d741f702f5b645572e9a036084edd257d4";

    error BadCrowd();
    error BadProof();

    /// @dev One check in progress: where the next (point, scalar) pair goes, and the numbers all terms share.
    struct Check {
        uint256 cursor;
        uint256 m; // digits
        uint256 x; // the challenge
        uint256 w; // the weight that keeps the four equations apart
        bytes bases;
    }

    /// @notice How many base-4 digits it takes to number a crowd of `count`.
    function digits(uint256 count) internal pure returns (uint256) {
        if (count < 2 || count > MAX_KEYS) revert BadCrowd();
        return count <= 4 ? 1 : count <= 16 ? 2 : count <= 64 ? 3 : 4;
    }

    /// @param ring    the crowd's keys, 96 bytes each; the caller vouches that each is a valid key
    /// @param scope   what the tag is for
    /// @param message what the proof is bound to
    /// @param proof   tag, A, B, C, D, X_j, Y_j (96 bytes each), f (three per digit), zA, zC, z (32 each)
    function verify(bytes memory ring, bytes32 scope, bytes32 message, bytes calldata proof)
        internal
        view
        returns (bool)
    {
        uint256 count = ring.length / 96;
        Check memory c;
        c.m = digits(count);
        uint256 headLength = (5 + 2 * c.m) * 96;
        if (proof.length != headLength + (3 * c.m + 3) * 32) revert BadProof();
        // A tag at infinity would belong to the secret 0.
        if (bytes32(proof[0:32]) | bytes32(proof[32:64]) | bytes32(proof[64:96]) == 0) revert BadProof();

        c.x = _scalarHash(abi.encodePacked(DOMAIN, scope, message, keccak256(ring), proof[:headLength]));
        c.w = _scalarHash(abi.encodePacked(c.x, proof[headLength:]));

        // 4m digit points, the keys, G, the proof's own 5 + 2m points, and H.
        bytes memory pairs = new bytes(160 * (4 * c.m + count + 1 + 5 + 2 * c.m + 1));
        uint256 start;
        assembly ("memory-safe") {
            start := add(pairs, 32)
        }
        c.cursor = start;
        c.bases = BASES;
        _keysAndDigits(c, ring, proof[headLength:]);
        _proofPoints(c, proof);
        _scopePoint(c, scope, _scalar(proof[headLength:], 3 * c.m + 2));

        return keccak256(BLS.msm(pairs)) == keccak256(new bytes(128));
    }

    /// @dev The terms of (1), (2) and (3) that are not points of the proof: digit points, keys and G.
    function _keysAndDigits(Check memory c, bytes memory ring, bytes calldata answers) private pure {
        uint256[] memory weights = new uint256[](1 << (2 * c.m));
        uint256 left = mulmod(c.w, c.w, Q);
        weights[0] = left;
        for (uint256 j; j < c.m; ++j) {
            uint256[4] memory f = _digitRow(answers, j, c.x);
            _digitPoints(c, j, f);
            _spread(weights, 1 << (2 * j), f);
            left = mulmod(left, c.x, Q);
        }

        // The keys' weights add up to w^2 x^m. The last key also stands in every empty place, so it takes
        // whatever the others leave.
        uint256 last = ring.length / 96 - 1;
        for (uint256 i; i < last; ++i) {
            _put(c, ring, i, weights[i]);
            left = addmod(left, Q - weights[i], Q);
        }
        _put(c, ring, last, left);

        // G: -(zA + w zC + w^2 z)
        uint256 blind = addmod(_scalar(answers, 3 * c.m), mulmod(c.w, _scalar(answers, 3 * c.m + 1), Q), Q);
        blind = addmod(blind, mulmod(mulmod(c.w, c.w, Q), _scalar(answers, 3 * c.m + 2), Q), Q);
        _put(c, c.bases, 0, _negate(blind));
    }

    /// @dev f for one digit. The first entry is not sent: a row adds up to x.
    function _digitRow(bytes calldata answers, uint256 j, uint256 x) private pure returns (uint256[4] memory f) {
        f[1] = _scalar(answers, 3 * j);
        f[2] = _scalar(answers, 3 * j + 1);
        f[3] = _scalar(answers, 3 * j + 2);
        f[0] = addmod(x, Q - addmod(addmod(f[1], f[2], Q), f[3], Q), Q);
    }

    /// @dev The points for digit j, each with -(f + w f(x - f)): its share of (1) and (2).
    function _digitPoints(Check memory c, uint256 j, uint256[4] memory f) private pure {
        for (uint256 i; i < 4; ++i) {
            uint256 square = mulmod(c.w, mulmod(f[i], addmod(c.x, Q - f[i], Q), Q), Q);
            _put(c, c.bases, 1 + 4 * j + i, _negate(addmod(f[i], square, Q)));
        }
    }

    /// @dev Multiply the table of weights out by one more digit: from `size` entries to four times as many.
    function _spread(uint256[] memory weights, uint256 size, uint256[4] memory f) private pure {
        for (uint256 i; i < size; ++i) {
            uint256 weight = weights[i];
            weights[i] = mulmod(weight, f[0], Q);
            weights[size + i] = mulmod(weight, f[1], Q);
            weights[2 * size + i] = mulmod(weight, f[2], Q);
            weights[3 * size + i] = mulmod(weight, f[3], Q);
        }
    }

    /// @dev tag, A, B, C, D, X_j, Y_j with their weights.
    function _proofPoints(Check memory c, bytes calldata proof) private pure {
        uint256 w2 = mulmod(c.w, c.w, Q);
        uint256 w3 = mulmod(w2, c.w, Q);
        uint256 xPower = 1;
        for (uint256 j; j < c.m; ++j) {
            _copy(c, proof, 5 + j, _negate(mulmod(w2, xPower, Q)));
            _copy(c, proof, 5 + c.m + j, _negate(mulmod(w3, xPower, Q)));
            xPower = mulmod(xPower, c.x, Q);
        }
        _copy(c, proof, 0, mulmod(w3, xPower, Q));
        _copy(c, proof, 1, 1);
        _copy(c, proof, 2, c.x);
        _copy(c, proof, 3, mulmod(c.w, c.x, Q));
        _copy(c, proof, 4, c.w);
    }

    /// @dev H, the point the scope hashes to: -w^3 z.
    function _scopePoint(Check memory c, bytes32 scope, uint256 z) private view {
        bytes memory h = BLS.hashToG1(scope, SCOPE_TAG);
        uint256 scalar = _negate(mulmod(mulmod(mulmod(c.w, c.w, Q), c.w, Q), z, Q));
        uint256 to = c.cursor;
        assembly ("memory-safe") {
            mcopy(to, add(h, 32), 128)
            mstore(add(to, 128), scalar)
        }
    }

    function _scalarHash(bytes memory input) private pure returns (uint256) {
        return uint256(keccak256(input)) % Q;
    }

    /// @dev Only the canonical form of a scalar is accepted.
    function _scalar(bytes calldata answers, uint256 place) private pure returns (uint256 value) {
        value = uint256(bytes32(answers[32 * place:32 * place + 32]));
        if (value >= Q) revert BadProof();
    }

    function _negate(uint256 a) private pure returns (uint256) {
        return a == 0 ? 0 : Q - a;
    }

    /// @dev Write point number `place` of a packed list, padded, with its scalar. The buffer starts as zeros.
    function _put(Check memory c, bytes memory points, uint256 place, uint256 scalar) private pure {
        uint256 to = c.cursor;
        assembly ("memory-safe") {
            let from := add(add(points, 32), mul(place, 96))
            mcopy(add(to, 16), from, 48)
            mcopy(add(to, 80), add(from, 48), 48)
            mstore(add(to, 128), scalar)
        }
        c.cursor = to + 160;
    }

    /// @dev The same for a point of the proof.
    function _copy(Check memory c, bytes calldata proof, uint256 place, uint256 scalar) private pure {
        uint256 to = c.cursor;
        assembly ("memory-safe") {
            let from := add(proof.offset, mul(place, 96))
            calldatacopy(add(to, 16), from, 48)
            calldatacopy(add(to, 80), add(from, 48), 48)
            mstore(add(to, 128), scalar)
        }
        c.cursor = to + 160;
    }
}
