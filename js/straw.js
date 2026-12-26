// The rules of a draw, the same as in src/StrawLauncher.sol and src/lib/Deal.sol.
import { concatBytes, hexToBytes, keccak, toBig, utf8ToBytes, word } from "./curve.js";
import { tagOf } from "./proof.js";

export const BOX = 255;
const addressBytes = (address) => hexToBytes(address.slice(2).toLowerCase());

/** abi.encode("Long Straw", chainId, launcher, seed), hashed: what a tag is made for. */
export function scopeOf({ chainId, launcher, seed }) {
  const name = utf8ToBytes("Long Straw");
  return keccak(concatBytes(
    word(128), word(chainId), new Uint8Array(12), addressBytes(launcher), seed,
    word(name.length), name, new Uint8Array(32 - name.length),
  ));
}

/** The proof is bound to the wallet that receives the seat or the refund. */
export const messageFor = (recipient) => concatBytes(addressBytes(recipient), new Uint8Array(12));

export const strawOf = (proof) => keccak(tagOf(proof));

/** A straw's length from 0 to 1, for people. */
export const lengthOf = (straw) => Number(toBig(straw) >> 203n) / 2 ** 53;

/**
 * The chance that a straw ends up among the longest `seats`, if everybody shows theirs.
 * @param {{length: number, longer: number, unshown: number, seats: number}} at  `longer` straws are on the table
 *   already; `unshown` ones, not counting this, are still to come, each as likely to have any length as any other
 */
export function chanceOf({ length, longer, unshown, seats }) {
  const room = seats - 1 - longer; // how many of those to come may be longer
  if (room < 0) return 0;
  if (room >= unshown) return 1;
  let log = unshown * Math.log(length), chance = Math.exp(log); // none of them is longer
  for (let k = 1; k <= room; k++) {
    log += Math.log((unshown - k + 1) / k) + Math.log(1 - length) - Math.log(length);
    chance += Math.exp(log);
  }
  return Math.min(1, chance);
}

/** Which entrant lands at `position` once the cards are shuffled with `seed`. */
export function dealAt(position, count, seed) {
  let half = 1;
  while (4 ** half < count) half++;
  const mask = (1 << half) - 1;
  let index = position;
  do {
    let left = index >> half, right = index & mask;
    for (let round = 0; round < 4; round++) {
      const mixed = keccak(concatBytes(seed, word(round), word(right)));
      [left, right] = [right, left ^ (((mixed[30] << 8) | mixed[31]) & mask)];
    }
    index = (left << half) | right;
  } while (index >= count);
  return index;
}

export const boxCount = (count) => Math.ceil(count / BOX);

/** The entrants in a box, in the contract's order. */
export function boxMembers(box, count, seed) {
  const members = [];
  for (let position = box; position < count; position += boxCount(count)) members.push(dealAt(position, count, seed));
  return members;
}

/** Where an entrant was dealt to. */
export function findPlace(number, count, seed) {
  for (let box = 0; box < boxCount(count); box++) {
    const members = boxMembers(box, count, seed), index = members.indexOf(number);
    if (index >= 0) return { box, index, members };
  }
  throw new Error("no such entrant");
}
