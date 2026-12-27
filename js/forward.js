// "This wallet drew that straw": for whoever wants it known. A claim hides which ticket it belongs to, and only the
// ticket's holder can lift that, for their own ticket and nobody else's. The proof shows that the ticket's key x·G and
// the straw's tag x·H hide the same x (Chaum and Pedersen 1992). Nothing goes on the chain.
import { concatBytes, decode, encode, G, hashToPoint, keccak, mod, Q, randomScalar, scalarFromHash, bytesToHex, hexToBytes, toBig, utf8ToBytes, word } from "./curve.js";
import { SCOPE_TAG } from "./proof.js";
import { scopeOf } from "./straw.js";

const DOMAIN = utf8ToBytes("Long Straw, coming forward v1");
const scopeIn = (draw) => scopeOf({ ...draw, seed: hexToBytes(draw.seed.slice(2)) });
const challenge = (scope, ...points) => scalarFromHash(keccak(concatBytes(DOMAIN, scope, ...points.map(encode))));

/** @returns {string} the ticket's number in the draw, its tag, and the proof, as hex */
export function comeForward(ticket, draw) {
  const number = draw.keys.findIndex((key) => key.toLowerCase() === ticket.key);
  if (number < 0) throw new Error("This ticket is not in this draw.");
  const scope = scopeIn(draw), H = hashToPoint(scope, SCOPE_TAG), r = randomScalar();
  const key = G.multiply(ticket.secret), tag = H.multiply(ticket.secret);
  const c = challenge(scope, key, tag, G.multiply(r), H.multiply(r));
  return bytesToHex(concatBytes(word(number).subarray(28), encode(tag), word(c), word(mod(r + c * ticket.secret))));
}

/** Whose straw is it? Nothing, if the proof is not for this draw. */
export function whoCame(proof, draw) {
  try {
    const bytes = hexToBytes(proof), number = Number(toBig(bytes.subarray(0, 4))), [c, z] = [toBig(bytes.subarray(100, 132)), toBig(bytes.subarray(132))];
    if (bytes.length !== 164 || c >= Q || z >= Q || !draw.keys[number]) return undefined;
    const scope = scopeIn(draw), H = hashToPoint(scope, SCOPE_TAG), key = decode(hexToBytes(draw.keys[number].slice(2))), tag = decode(bytes.subarray(4, 100));
    // r·G = z·G - c·key, and the same with H and the tag.
    const back = (base, point) => base.multiplyUnsafe(z).subtract(point.multiplyUnsafe(c));
    if (challenge(scope, key, tag, back(G, key), back(H, tag)) !== c) return undefined;
    return { number, straw: "0x" + bytesToHex(keccak(bytes.subarray(4, 100))) };
  } catch {
    return undefined;
  }
}
