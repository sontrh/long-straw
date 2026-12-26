// Writes the fixtures the Solidity tests read, so that js/ and src/ check each other.
// Keys come from a fixed seed; proofs are random, so they differ from run to run.
import fs from "node:fs";
import { fetchRound, uncompress, CHAIN } from "../../js/drand.js";
import { bytesToHex, concatBytes, hexToBytes, keccak, scalarFromHash, utf8ToBytes, word } from "../../js/curve.js";
import { prove, publicKey, tagFor } from "../../js/proof.js";
import { boxMembers, findPlace, messageFor, scopeOf, strawOf } from "../../js/straw.js";

const hex = (bytes) => "0x" + bytesToHex(bytes);
const save = (name, value) => fs.writeFileSync(new URL(name, import.meta.url), JSON.stringify(value, null, 1) + "\n");
const secret = (i) => scalarFromHash(keccak(utf8ToBytes(`fixture key ${i}`)));
const keys = Array.from({ length: 300 }, (_, i) => publicKey(secret(i)));

// 1. Proofs for crowds of 2 to 256.
const scope = keccak(utf8ToBytes("fixture scope")), message = word(0xc0de);
save("proofs.json", {
  proofs: [[2, 0], [3, 2], [4, 3], [5, 4], [16, 0], [17, 16], [64, 33], [65, 7], [200, 199], [256, 137]].map(
    ([count, index]) => {
      const ring = keys.slice(0, count);
      return {
        count, index, scope: hex(scope), message: hex(message), ring: hex(concatBytes(...ring)),
        tag: hex(tagFor(secret(index), scope)),
        proof: hex(prove({ ring, index, secret: secret(index), scope, message })),
      };
    },
  ),
});

// 2. Real beacons, with the random number drand publishes for them.
const beacons = [];
for (const round of [35161847, 35161846, 35161845, 35161844, 1, 20000000]) {
  const { signature } = await fetchRound(round);
  const published = await (await fetch(`https://drand.cloudflare.com/${CHAIN}/public/${round}`)).json();
  beacons.push({ randomness: "0x" + published.randomness, round, signature: hex(uncompress(signature)) });
}
save("beacons.json", { beacons });

// 3. A whole draw of 300 entrants, claimed by js/. The address is where the test's launcher ends up.
const launcher = process.env.LAUNCHER ?? JSON.parse(fs.readFileSync(new URL("draw.json", import.meta.url), "utf8")).launcher;
const seed = hexToBytes(beacons[0].randomness.slice(2)), count = 300, seats = 2;
const drawScope = scopeOf({ chainId: 31337, launcher, seed });
const claims = [0, 1, 2, 150, 298, 299].map((number) => {
  const { box, index, members } = findPlace(number, count, seed);
  const recipient = "0x" + bytesToHex(keccak(word(number)).slice(12));
  const proof = prove({
    ring: members.map((i) => keys[i]), index, secret: secret(number), scope: drawScope, message: messageFor(recipient),
  });
  return { box, number, proof: hex(proof), recipient, straw: hex(strawOf(proof)) };
});
const longest = claims.map(({ straw }) => straw).sort().slice(-seats);
for (const claim of claims) claim.seat = longest.includes(claim.straw);
save("draw.json", {
  claims, count, keys: hex(concatBytes(...keys)), launcher, scope: hex(drawScope), seats,
  secondBox: boxMembers(1, count, seed),
});
console.log("proofs, beacons, and a draw with", claims.length, "claims for", seats, "seats");
