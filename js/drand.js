// drand quicknet: a public random number every three seconds. https://docs.drand.love
import { bls12_381 } from "@noble/curves/bls12-381.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { G, bytesToHex, encode, hashToPoint, hexToBytes, Point } from "./curve.js";

export const CHAIN = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971";
export const GENESIS = 1692803367;
export const PERIOD = 3;
const TAG = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";
const PUBLIC_KEY =
  "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a";

/** The first round published at or after `time` (unix seconds). */
export const roundAt = (time) => (time <= GENESIS ? 1 : Math.ceil((time - GENESIS) / PERIOD) + 1);
export const timeOf = (round) => GENESIS + (round - 1) * PERIOD;

/** Any one of these will do: a signature proves itself, so it does not matter who hands it over. */
const SOURCES = [
  (round) => `https://api.drand.sh/v2/beacons/quicknet/rounds/${round}`,
  (round) => `https://drand.cloudflare.com/${CHAIN}/public/${round}`,
  (round) => `https://api.drand.sh/${CHAIN}/public/${round}`,
];

/** @returns {Promise<{round: number, signature: Uint8Array}>} the 48-byte signature, checked */
export async function fetchRound(round = "latest") {
  let failure;
  for (const source of SOURCES) {
    try {
      const reply = await fetch(source(round), { signal: AbortSignal.timeout(8000) });
      if (!reply.ok) throw new Error(`drand answered ${reply.status}`);
      const body = await reply.json();
      const signature = hexToBytes(body.signature);
      if (round !== "latest" && body.round !== round) throw new Error("drand sent another round");
      if (!verify(body.round, signature)) throw new Error("drand sent a signature that does not check out");
      return { round: body.round, signature };
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

const roundMessage = (round) => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(round));
  return sha256(bytes);
};

/** Is this the network's signature on that round? */
export function verify(round, signature) {
  const key = bls12_381.G2.Point.fromHex(PUBLIC_KEY);
  const product = bls12_381.pairingBatch([
    { g1: Point.fromBytes(signature).negate(), g2: bls12_381.G2.Point.BASE },
    { g1: hashToPoint(roundMessage(round), TAG), g2: key },
  ]);
  return bls12_381.fields.Fp12.eql(product, bls12_381.fields.Fp12.ONE);
}

/** The round's random number, and the seed of a draw. */
export const randomness = (signature) => sha256(signature);

/** The form the contract takes: 96 bytes, x then y. */
export const uncompress = (signature) => encode(Point.fromBytes(signature));
export { G, bytesToHex };
