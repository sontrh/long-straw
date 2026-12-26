// A ticket is one secret number. Its public key goes on the chain with the entry; the secret stays with the player
// and makes the claim. Whoever has the secret has the ticket.
import { bytesToHex, concatBytes, hexToBytes, keccak, randomScalar, scalarFromHash, utf8ToBytes, word } from "./curve.js";
import { prove, publicKey, tagFor } from "./proof.js";
import { findPlace, lengthOf, messageFor, scopeOf, strawOf } from "./straw.js";

/** What a wallet signs to make a ticket. The same wallet can sign it again to get a lost ticket back. */
export const ticketMessage = ({ chainId, launcher }) =>
  `This makes your Long Straw ticket.\n\nDraw: ${launcher.toLowerCase()}\nChain: ${chainId}\n\n` +
  `Anyone who gets this signature can claim in your name. Sign it only on the Long Straw site.`;

export const ticketFromSignature = (signature, draw) =>
  makeTicket(scalarFromHash(keccak(concatBytes(utf8ToBytes("Long Straw ticket"), hexToBytes(signature.slice(2))))), draw);

export const randomTicket = (draw) => makeTicket(randomScalar(), draw);

const makeTicket = (secret, { chainId, launcher }) => ({
  chainId, launcher: launcher.toLowerCase(), secret, key: "0x" + bytesToHex(publicKey(secret)),
});

export const ticketToFile = ({ chainId, launcher, secret }) =>
  JSON.stringify({ note: "Long Straw ticket. Keep it to yourself: whoever has it can claim.", chainId, launcher, secret: "0x" + bytesToHex(word(secret)) }, null, 2);

export function ticketFromFile(text) {
  const { chainId, launcher, secret } = JSON.parse(text);
  if (!/^0x[0-9a-f]{40}$/.test(launcher) || !/^0x[0-9a-f]{64}$/.test(secret) || !Number.isInteger(chainId)) {
    throw new Error("This is not a Long Straw ticket.");
  }
  return makeTicket(BigInt(secret), { chainId, launcher });
}

/** The straw a ticket drew. Only the holder of its secret can tell. */
export function strawFor(ticket, draw) {
  const straw = keccak(tagFor(ticket.secret, scopeOf({ ...draw, seed: hexToBytes(draw.seed.slice(2)) })));
  return { straw: "0x" + bytesToHex(straw), length: lengthOf(straw) };
}

/**
 * The claim for a ticket: which box its key was dealt into, and the proof for this recipient.
 * @param {{secret: bigint, key: string}} ticket
 * @param {{chainId, launcher, seed: string, keys: string[]}} draw  keys in order of entry
 */
export function makeClaim(ticket, draw, recipient) {
  const number = draw.keys.findIndex((key) => key.toLowerCase() === ticket.key);
  if (number < 0) throw new Error("This ticket is not in this draw.");
  const seed = hexToBytes(draw.seed.slice(2)), count = draw.keys.length;
  const { box, index, members } = findPlace(number, count, seed);
  const ring = members.map((i) => hexToBytes(draw.keys[i].slice(2)));
  const scope = scopeOf({ chainId: draw.chainId, launcher: draw.launcher, seed });
  const proof = prove({ ring, index, secret: ticket.secret, scope, message: messageFor(recipient) });
  return {
    launcher: draw.launcher, box, recipient, proof: "0x" + bytesToHex(proof),
    straw: "0x" + bytesToHex(strawOf(proof)), crowd: members.length,
  };
}
