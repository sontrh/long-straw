// BLS12-381 G1, in the byte layout the contracts use: x then y, 48 bytes each, big-endian.
import { bls12_381 } from "@noble/curves/bls12-381.js";
import { pippenger } from "@noble/curves/abstract/curve.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { concatBytes, hexToBytes, bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";

export { concatBytes, hexToBytes, bytesToHex, utf8ToBytes };
export const keccak = keccak_256;
export const Point = bls12_381.G1.Point;
export const Q = Point.Fn.ORDER;
export const G = Point.BASE;

export const mod = (a) => ((a % Q) + Q) % Q;
export const toBig = (bytes) => BigInt("0x" + bytesToHex(bytes));
export const word = (n) => hexToBytes(BigInt(n).toString(16).padStart(64, "0"));
export const scalarFromHash = (bytes) => toBig(bytes) % Q;

/** A uniform secret scalar, never zero. */
export const randomScalar = (random = randomBytes) => (toBig(random(48)) % (Q - 1n)) + 1n;

export const encode = (point) => point.toBytes(false);

/** Reads 96 bytes; refuses anything that is not a point of the prime-order group, or is infinity. */
export function decode(bytes) {
  if (bytes.length !== 96) throw new Error("a point is 96 bytes");
  const point = Point.fromAffine({ x: toBig(bytes.subarray(0, 48)), y: toBig(bytes.subarray(48)) });
  point.assertValidity();
  if (point.is0()) throw new Error("the point at infinity is not a key");
  return point;
}

/** RFC 9380, suite BLS12381G1_XMD:SHA-256_SSWU_RO_. */
export const hashToPoint = (message, tag) => bls12_381.G1.hashToCurve(message, { DST: tag });

/** Sum of scalar * point. Zero scalars are fine. */
export function sum(points, scalars) {
  const p = [], s = [];
  points.forEach((point, i) => { if (scalars[i] !== 0n) { p.push(point); s.push(scalars[i]); } });
  return p.length ? pippenger(Point, p, s) : Point.ZERO;
}
