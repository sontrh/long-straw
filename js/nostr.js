// How a claim reaches somebody who will carry it to the chain, without a server of ours: public Nostr relays.
// Each note is signed with a throwaway key. A claim is safe to publish: it cannot be changed, only delivered.
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";

export const RELAYS = ["wss://nos.lol", "wss://nostr.mom", "wss://relay.primal.net", "wss://relay.snort.social"];
const KIND = 9731;
const topic = (chainId) => `long-straw-${chainId}`;
const now = () => Math.floor(Date.now() / 1000);

function sign(tags, content) {
  const secret = schnorr.utils.randomSecretKey(), pubkey = bytesToHex(schnorr.getPublicKey(secret));
  const note = { pubkey, created_at: now(), kind: KIND, tags, content };
  const id = sha256(utf8ToBytes(JSON.stringify([0, pubkey, note.created_at, KIND, tags, content])));
  return { id: bytesToHex(id), ...note, sig: bytesToHex(schnorr.sign(id, secret, randomBytes(32))) };
}

/** Open a relay, hand it over to `talk`, and close it. Resolves to undefined if the relay does not play along. */
function visit(url, timeout, talk) {
  return new Promise((resolve) => {
    let socket;
    const done = (value) => { clearTimeout(timer); try { socket?.close(); } catch {} resolve(value); };
    const timer = setTimeout(done, timeout);
    try { socket = new WebSocket(url); } catch { return done(); }
    socket.onerror = () => done();
    socket.onclose = () => done();
    talk(socket, done);
  });
}

/** Publish a claim on every relay. Resolves to the number of relays that took it. */
export async function publishClaim(chainId, { launcher, box, recipient, proof }, relays = RELAYS) {
  const note = sign([["t", topic(chainId)]], JSON.stringify({ launcher, box, recipient, proof }));
  const taken = await Promise.all(relays.map((url) => visit(url, 10_000, (socket, done) => {
    socket.onopen = () => socket.send(JSON.stringify(["EVENT", note]));
    socket.onmessage = ({ data }) => {
      const [type, id, ok] = JSON.parse(data);
      if (type === "OK" && id === note.id) done(ok);
    };
  })));
  return taken.filter(Boolean).length;
}

/** Every claim published since `since`, each once. Anybody can write there, so check them before use. */
export async function fetchClaims(chainId, since = now() - 8 * 86400, relays = RELAYS) {
  const claims = new Map();
  await Promise.all(relays.map((url) => visit(url, 10_000, (socket, done) => {
    socket.onopen = () => socket.send(JSON.stringify(["REQ", "claims", { kinds: [KIND], "#t": [topic(chainId)], since }]));
    socket.onmessage = ({ data }) => {
      const [type, , note] = JSON.parse(data);
      if (type === "EOSE" || type === "CLOSED") return done();
      if (type !== "EVENT") return;
      try {
        const { launcher, box, recipient, proof } = JSON.parse(note.content);
        const address = /^0x[0-9a-fA-F]{40}$/;
        if (!address.test(launcher) || !address.test(recipient) || !Number.isInteger(box) || box < 0) return;
        if (!/^0x[0-9a-f]{1728,3456}$/.test(proof)) return;
        claims.set(launcher.toLowerCase() + proof, { launcher: launcher.toLowerCase(), box, recipient, proof });
      } catch { /* somebody else's note */ }
    };
  })));
  return [...claims.values()];
}

