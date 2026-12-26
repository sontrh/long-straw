// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {BLS} from "src/lib/BLS.sol";
import {OneOfMany} from "src/lib/OneOfMany.sol";
import {Prover} from "test/support/Prover.sol";

/// The library behind an external call, the way a launcher uses it.
contract Verifier {
    function verify(bytes memory ring, bytes32 scope, bytes32 message, bytes calldata proof)
        external
        view
        returns (bool)
    {
        return OneOfMany.verify(ring, scope, message, proof);
    }
}

contract OneOfManyTest is Test {
    using stdJson for string;

    struct Case {
        uint256 count;
        bytes32 scope;
        bytes32 message;
        bytes ring;
        bytes tag;
        bytes proof;
    }

    Verifier verifier = new Verifier();
    Case[] cases;

    function setUp() public {
        string memory json = vm.readFile("test/fixtures/proofs.json");
        for (uint256 i; i < 10; ++i) {
            string memory at = string.concat(".proofs[", vm.toString(i), "]");
            Case storage c = cases.push();
            c.count = json.readUint(string.concat(at, ".count"));
            c.scope = json.readBytes32(string.concat(at, ".scope"));
            c.message = json.readBytes32(string.concat(at, ".message"));
            c.ring = json.readBytes(string.concat(at, ".ring"));
            c.tag = json.readBytes(string.concat(at, ".tag"));
            c.proof = json.readBytes(string.concat(at, ".proof"));
        }
    }

    /// Refused, whether by returning false or by reverting.
    function _refused(bytes memory ring, bytes32 scope, bytes32 message, bytes memory proof)
        internal
        view
        returns (bool)
    {
        try verifier.verify{gas: 5_000_000}(ring, scope, message, proof) returns (bool ok) {
            return !ok;
        } catch {
            return true;
        }
    }

    function _ring(uint256 count, uint256 seed) internal view returns (bytes memory ring) {
        for (uint256 i; i < count; ++i) {
            ring = abi.encodePacked(ring, Prover.publicKey(_secret(seed, i)));
        }
    }

    function _secret(uint256 seed, uint256 i) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode("secret", seed, i))) % (BLS.Q - 1) + 1;
    }

    function _slice(bytes memory b, uint256 from, uint256 length) internal pure returns (bytes memory out) {
        out = new bytes(length);
        for (uint256 i; i < length; ++i) {
            out[i] = b[from + i];
        }
    }

    // ── what must pass ──

    /// Proofs from js/proof.js, for crowds of 2 to 256.
    function test_acceptsProofsFromJavascript() public {
        for (uint256 i; i < 10; ++i) {
            Case memory c = cases[i];
            uint256 before = gasleft();
            bool ok = verifier.verify(c.ring, c.scope, c.message, c.proof);
            emit log_named_uint(string.concat("gas, crowd of ", vm.toString(c.count)), before - gasleft());
            assertTrue(ok);
            assertEq(_slice(c.proof, 0, 96), c.tag);
        }
    }

    /// Any crowd, any place in it, any scope and message.
    /// forge-config: default.fuzz.runs = 60
    function testFuzz_acceptsAnyHonestProof(uint256 seed, uint8 size, uint256 place, bytes32 scope, bytes32 message)
        public
        view
    {
        uint256 count = bound(size, 2, 40);
        uint256 index = place % count;
        bytes memory ring = _ring(count, seed);
        bytes memory proof = Prover.prove(ring, scope, message, Prover.Witness(index, _secret(seed, index), seed));
        assertTrue(verifier.verify(ring, scope, message, proof));
        assertEq(_slice(proof, 0, 96), Prover.tag(_secret(seed, index), scope));
    }

    /// The same key gives the same tag whatever else changes, and another scope gives another tag.
    function test_oneKeyHasOneTagPerScope() public view {
        bytes memory ring = _ring(9, 1);
        bytes memory a = Prover.prove(ring, "s", "to A", Prover.Witness(4, _secret(1, 4), 111));
        bytes memory b = Prover.prove(ring, "s", "to B", Prover.Witness(4, _secret(1, 4), 222));
        bytes memory c = Prover.prove(ring, "t", "to A", Prover.Witness(4, _secret(1, 4), 111));
        bytes memory d = Prover.prove(ring, "s", "to A", Prover.Witness(5, _secret(1, 5), 111));
        assertEq(_slice(a, 0, 96), _slice(b, 0, 96));
        assertNotEq(_slice(a, 0, 96), _slice(c, 0, 96));
        assertNotEq(_slice(a, 0, 96), _slice(d, 0, 96));
        assertNotEq(keccak256(a), keccak256(b));
    }

    // ── what must fail ──

    /// Change any one byte anywhere in a proof and it is refused.
    /// forge-config: default.fuzz.runs = 300
    function testFuzz_refusesAnyChangedByte(uint256 which, uint256 at, uint8 change) public view {
        Case memory c = cases[which % 6];
        vm.assume(change != 0);
        c.proof[at % c.proof.length] ^= bytes1(change);
        assertTrue(_refused(c.ring, c.scope, c.message, c.proof));
    }

    function test_refusesAnotherContext() public view {
        Case memory c = cases[4];
        assertFalse(_refused(c.ring, c.scope, c.message, c.proof));
        assertTrue(_refused(c.ring, c.scope, bytes32(uint256(c.message) + 1), c.proof));
        assertTrue(_refused(c.ring, bytes32(uint256(c.scope) + 1), c.message, c.proof));
        // the same crowd without its last member, and in another order
        assertTrue(_refused(_slice(c.ring, 0, c.ring.length - 96), c.scope, c.message, c.proof));
        bytes memory swapped =
            abi.encodePacked(_slice(c.ring, 96, 96), _slice(c.ring, 0, 96), _slice(c.ring, 192, c.ring.length - 192));
        assertTrue(_refused(swapped, c.scope, c.message, c.proof));
    }

    /// Somebody whose key is not in the crowd cannot prove anything, whichever place they pretend to have.
    function test_refusesAnOutsider() public view {
        bytes memory ring = _ring(16, 1);
        for (uint256 i; i < 16; ++i) {
            bytes memory proof = Prover.prove(ring, "s", "m", Prover.Witness(i, _secret(2, i), i));
            assertTrue(_refused(ring, "s", "m", proof));
        }
    }

    /// A member cannot show another member's tag, or a made-up one, to get a second straw.
    function test_refusesATagThatIsNotTheirs() public view {
        bytes memory ring = _ring(16, 1);
        Prover.Witness memory witness = Prover.Witness(3, _secret(1, 3), 9);
        assertFalse(_refused(ring, "s", "m", Prover.proveWithTag(ring, "s", "m", witness, _secret(1, 3))));
        assertTrue(_refused(ring, "s", "m", Prover.proveWithTag(ring, "s", "m", witness, _secret(1, 4))));
        assertTrue(_refused(ring, "s", "m", Prover.proveWithTag(ring, "s", "m", witness, 12345)));
        assertTrue(_refused(ring, "s", "m", Prover.proveWithTag(ring, "s", "m", witness, 0)));
    }

    /// The secret 0 fits the empty key and makes the empty tag. A launcher takes no empty key, and the library
    /// would not take the tag either.
    function test_refusesTheSecretZero() public view {
        bytes memory ring = _ring(4, 1);
        for (uint256 i; i < 96; ++i) {
            ring[i] = 0;
        }
        assertTrue(_refused(ring, "s", "m", Prover.prove(ring, "s", "m", Prover.Witness(0, 0, 9))));
    }

    /// There is one way to write each number: adding the group order gives the same number, and is refused.
    function test_refusesTheSameNumberWrittenAnotherWay() public view {
        Case memory c = cases[4];
        uint256 last = c.proof.length - 32;
        uint256 tried;
        for (uint256 at = last; at > last - 9 * 32; at -= 32) {
            bytes memory proof = bytes.concat(c.proof);
            uint256 value = uint256(bytes32(_slice(proof, at, 32)));
            if (value > type(uint256).max - BLS.Q) continue;
            ++tried;
            assembly ("memory-safe") {
                mstore(
                    add(add(proof, 32), at),
                    add(value, 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001)
                )
            }
            assertTrue(_refused(c.ring, c.scope, c.message, proof));
        }
        assertGt(tried, 0);
    }

    /// Somebody enters with an ordinary key and with one built from it, M1 = 2 M0 - s G. The mix 2 M0 - M1 has a
    /// secret they know, s, and would show a straw that belongs to no ticket. Digits other than 0 and 1 are what
    /// such a mix needs, and they are refused.
    function test_refusesAMixOfKeys() public view {
        uint256 s = 777;
        bytes memory m0 = Prover.publicKey(_secret(1, 0));
        bytes memory m1 = Prover.publicKey(addmod(mulmod(2, _secret(1, 0), BLS.Q), BLS.Q - s, BLS.Q));
        bytes memory ring = abi.encodePacked(m0, m1, Prover.publicKey(5), Prover.publicKey(6));
        Prover.Witness memory witness = Prover.Witness(0, s, 1);
        assertTrue(_refused(ring, "s", "m", Prover.proveMix(ring, "s", "m", witness, [2, BLS.Q - 1, 0, 0])));
        // the same tool with honest digits makes a proof that passes, so it is the mix that is refused
        witness.secret = _secret(1, 0);
        assertFalse(_refused(ring, "s", "m", Prover.proveMix(ring, "s", "m", witness, [uint256(1), 0, 0, 0])));
    }

    function test_refusesWrongLengthsAndSizes() public view {
        Case memory c = cases[4];
        assertTrue(_refused(c.ring, c.scope, c.message, _slice(c.proof, 0, c.proof.length - 1)));
        assertTrue(_refused(c.ring, c.scope, c.message, abi.encodePacked(c.proof, bytes1(0))));
        assertTrue(_refused(c.ring, c.scope, c.message, ""));
        assertTrue(_refused(_slice(c.ring, 0, 96), c.scope, c.message, c.proof));
        assertTrue(_refused("", c.scope, c.message, c.proof));
    }

    // ── the constants ──

    /// The digit points really are the hashes the comment says they are.
    function test_digitPointsAreHashes() public view {
        bytes memory bases = OneOfMany.BASES;
        assertEq(bases.length, 17 * 96);
        for (uint256 i; i < 16; ++i) {
            bytes memory point = BLS.hashToG1(bytes32(i), "LONG-STRAW-V1-MATRIX-WITH-BLS12381G1_XMD:SHA-256_SSWU_RO_");
            assertEq(BLS.pad(_slice(bases, 96 * (i + 1), 96)), point);
        }
        // and the first one is the generator everybody uses
        assertEq(
            _slice(bases, 0, 96),
            hex"17f1d3a73197d7942695638c4fa9ac0fc3688c4f9774b905a14e3a3f171bac586c55e83ff97a1aeffb3af00adb22c6bb08b3f481e3aaa0f1a09e30ed741d8ae4fcf5e095d5d00af600db18cb2c04b3edd03cc744a2888ae40caa232946c5e7e1"
        );
    }
}
