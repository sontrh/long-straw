// "One of these keys is mine, and this is its tag": the proof a claim carries.
//
// A one-out-of-many proof (Groth and Kohlweiss 2015, with the base-n digits of Bootle et al. 2015) that also
// ties the hidden key to a tag, the way Triptych does (Noether and Goodell 2020). Given public keys
// M_i = x_i G and a point H made from the scope, it proves knowledge of l and x with M_l = x G and tag = x H.
// No trusted setup, no circuit. src/lib/OneOfMany.sol checks it on chain and explains the equations.
import {
  G, Q, Point, concatBytes, decode, encode, hashToPoint, keccak, mod, randomScalar, scalarFromHash, sum, toBig,
  utf8ToBytes, word,
} from "./curve.js";

export const BASE = 4;
export const MAX_KEYS = 256;
const DOMAIN = keccak(utf8ToBytes("Long Straw one-of-many v1"));
export const SCOPE_TAG = "LONG-STRAW-V1-SCOPE-WITH-BLS12381G1_XMD:SHA-256_SSWU_RO_";
export const MATRIX_TAG = "LONG-STRAW-V1-MATRIX-WITH-BLS12381G1_XMD:SHA-256_SSWU_RO_";

/** Sixteen points nobody knows a relation between: digit j, value i is hashed from the number 4j + i. */
export const MATRIX = Array.from({ length: 16 }, (_, k) => hashToPoint(word(k), MATRIX_TAG));

/** How many base-4 digits it takes to number `count` keys. */
export function digits(count) {
  if (count < 2 || count > MAX_KEYS) throw new Error(`a crowd is 2 to ${MAX_KEYS} keys`);
  let m = 1;
  while (BASE ** m < count) m++;
  return m;
}

export const publicKey = (secret) => encode(G.multiply(secret));
export const tagFor = (secret, scope) => encode(hashToPoint(scope, SCOPE_TAG).multiply(secret));

const challenge = (scope, message, ring, head) =>
  scalarFromHash(keccak(concatBytes(DOMAIN, scope, message, keccak(concatBytes(...ring)), head)));

const commit = (table, blind) =>
  sum([G, ...MATRIX.slice(0, table.length * BASE)], [blind, ...table.flat()]);

/**
 * @param {Uint8Array[]} ring   the crowd's keys, 96 bytes each, in the contract's order
 * @param {number} index        which one is ours
 * @param {bigint} secret       its secret
 * @param {Uint8Array} scope    32 bytes: what the tag is for
 * @param {Uint8Array} message  32 bytes the proof is bound to
 * @returns {Uint8Array} tag, A, B, C, D, X[m], Y[m] (96 bytes each), then f[m][1..3], zA, zC, z (32 each)
 */
export function prove({ ring, index, secret, scope, message, random }) {
  const count = ring.length, m = digits(count), size = BASE ** m;
  const keys = ring.map((bytes) => Point.fromAffine({ x: toBig(bytes.subarray(0, 48)), y: toBig(bytes.subarray(48)) }));
  if (!keys[index]?.equals(G.multiply(secret))) throw new Error("this secret does not open the key at that place");
  const H = hashToPoint(scope, SCOPE_TAG), tag = H.multiply(secret), pick = () => randomScalar(random);

  // The hidden index, one row per digit, with a random mask for each row.
  const digit = Array.from({ length: m }, (_, j) => Math.floor(index / BASE ** j) % BASE);
  const one = digit.map((d) => Array.from({ length: BASE }, (_, i) => (i === d ? 1n : 0n)));
  const mask = digit.map(() => {
    const row = [0n, pick(), pick(), pick()];
    row[0] = mod(-(row[1] + row[2] + row[3]));
    return row;
  });
  const [rA, rB, rC, rD] = [pick(), pick(), pick(), pick()];
  const A = commit(mask, rA);
  const B = commit(one, rB);
  const C = commit(mask.map((row, j) => row.map((a, i) => mod(a * (1n - 2n * one[j][i])))), rC);
  const D = commit(mask.map((row) => row.map((a) => mod(-a * a))), rD);

  // Each key's weight is a polynomial in the challenge; only ours has degree m. X hides the lower terms.
  let weights = [[1n]];
  for (let j = 0; j < m; j++) {
    const next = [];
    for (let d = 0; d < BASE; d++) {
      for (const poly of weights) {
        const out = Array(poly.length + 1).fill(0n);
        poly.forEach((c, k) => {
          out[k] = mod(out[k] + c * mask[j][d]);
          out[k + 1] = mod(out[k + 1] + c * one[j][d]);
        });
        next.push(out);
      }
    }
    weights = next;
  }
  const rho = Array.from({ length: m }, pick);
  const X = rho.map((r, j) => {
    const scalars = Array(count).fill(0n);
    // Places past the end of the crowd are filled with its last key.
    for (let i = 0; i < size; i++) scalars[Math.min(i, count - 1)] += weights[i][j];
    return sum([G, ...keys], [r, ...scalars.map(mod)]);
  });
  const Y = rho.map((r) => H.multiply(r));

  const head = concatBytes(...[tag, A, B, C, D, ...X, ...Y].map(encode));
  const xi = challenge(scope, message, ring, head);
  const f = mask.map((row, j) => row.map((a, i) => mod(one[j][i] * xi + a)));
  const zA = mod(rB * xi + rA), zC = mod(rC * xi + rD);
  let z = secret, power = 1n;
  for (let j = 0; j < m; j++) z = mod(z * xi);
  for (const r of rho) { z = mod(z - r * power); power = mod(power * xi); }
  return concatBytes(head, ...f.flatMap((row) => row.slice(1).map(word)), word(zA), word(zC), word(z));
}

/** The same check the contract makes. Relayers use it to drop junk before paying for gas. */
export function verify({ ring, scope, message, proof }) {
  try {
    const count = ring.length, m = digits(count), headLength = (5 + 2 * m) * 96;
    if (proof.length !== headLength + (3 * m + 3) * 32) return false;
    const head = proof.subarray(0, headLength);
    const [tag, A, B, C, D, ...rest] = Array.from({ length: 5 + 2 * m }, (_, i) => {
      const at = head.subarray(i * 96, i * 96 + 96);
      if (i > 0 && at.every((b) => b === 0)) return Point.ZERO;
      return decode(at);
    });
    const scalars = Array.from({ length: 3 * m + 3 }, (_, i) => toBig(proof.subarray(headLength + i * 32, headLength + i * 32 + 32)));
    if (scalars.some((s) => s >= Q)) return false;
    const xi = challenge(scope, message, ring, head);
    const [zA, zC, z] = scalars.slice(3 * m);
    const f = Array.from({ length: m }, (_, j) => {
      const row = scalars.slice(3 * j, 3 * j + 3);
      return [mod(xi - row[0] - row[1] - row[2]), ...row];
    });
    const H = hashToPoint(scope, SCOPE_TAG), keys = ring.map(decode);
    const same = (left, right) => left.equals(right);
    if (!same(A.add(B.multiplyUnsafe(xi)), commit(f, zA))) return false;
    if (!same(C.multiplyUnsafe(xi).add(D), commit(f.map((row) => row.map((v) => mod(v * (xi - v)))), zC))) return false;
    let weights = [1n];
    for (const row of f) weights = row.flatMap((v) => weights.map((w) => mod(w * v)));
    const last = Array(count).fill(0n);
    weights.forEach((w, i) => { last[Math.min(i, count - 1)] += w; });
    const powers = Array.from({ length: m + 1 }, (_, j) => mod(xi ** BigInt(j)));
    const low = powers.slice(0, m).map((p) => mod(-p));
    if (!sum([...keys, ...rest.slice(0, m), G], [...last.map(mod), ...low, mod(-z)]).is0()) return false;
    return sum([tag, ...rest.slice(m), H], [powers[m], ...low, mod(-z)]).is0();
  } catch {
    return false;
  }
}

export const tagOf = (proof) => proof.subarray(0, 96);
