import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak, word } from "../../js/curve.js";
import { boxCount, boxMembers, chanceOf, findPlace, lengthOf } from "../../js/straw.js";

const seed = keccak(word(1));

test("everybody is dealt into one box, and boxes differ by one ticket at most", () => {
  for (const count of [1, 8, 255, 256, 700]) {
    const boxes = Array.from({ length: boxCount(count) }, (_, box) => boxMembers(box, count, seed));
    assert.deepEqual(boxes.flat().sort((a, b) => a - b), Array.from({ length: count }, (_, i) => i));
    const sizes = boxes.map((box) => box.length);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1 && Math.max(...sizes) <= 255);
    const { box, index } = findPlace(count - 1, count, seed);
    assert.equal(boxes[box][index], count - 1);
  }
});

test("lengths go from 0 to 1 in the order of the straws", () => {
  assert.equal(lengthOf(new Uint8Array(32)), 0);
  assert.ok(lengthOf(new Uint8Array(32).fill(255)) > 0.999999);
  assert.equal(lengthOf(word(1n << 255n)), 0.5);
});

test("the chance of a seat is what a million draws would give", () => {
  // a straw of length 0.7, four seats, 15 others still hidden: at most three of them may be longer
  let wins = 0;
  const tries = 200_000;
  for (let i = 0; i < tries; i++) {
    let longer = 0;
    for (let k = 0; k < 15; k++) if (Math.random() > 0.7) longer++;
    if (longer <= 3) wins++;
  }
  assert.ok(Math.abs(chanceOf({ length: 0.7, longer: 0, unshown: 15, seats: 4 }) - wins / tries) < 0.006);
});

test("the chance of a seat at the edges", () => {
  assert.equal(chanceOf({ length: 0.99, longer: 4, unshown: 3, seats: 4 }), 0, "four longer ones hold the four seats");
  assert.equal(chanceOf({ length: 0.01, longer: 0, unshown: 3, seats: 4 }), 1, "nobody can push it out");
  assert.ok(chanceOf({ length: 0.5, longer: 0, unshown: 5000, seats: 2800 }) > 0.999, "no trouble with tiny numbers");
  assert.ok(chanceOf({ length: 0.5, longer: 0, unshown: 5000, seats: 2200 }) < 0.001);
});
