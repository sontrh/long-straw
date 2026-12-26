// The smallest Nostr relay that will do for a test: keeps notes in memory, answers by topic.
import { WebSocketServer } from "ws";

export function startRelay(port) {
  const notes = [];
  const server = new WebSocketServer({ port, host: "127.0.0.1" });
  server.on("connection", (socket) => socket.on("message", (data) => {
    const [type, a, b] = JSON.parse(data);
    if (type === "EVENT") {
      notes.push(a);
      socket.send(JSON.stringify(["OK", a.id, true, ""]));
    } else if (type === "REQ") {
      for (const note of notes) if (b["#t"].includes(note.tags[0][1])) socket.send(JSON.stringify(["EVENT", a, note]));
      socket.send(JSON.stringify(["EOSE", a]));
    }
  }));
  return { url: `ws://127.0.0.1:${port}`, notes, close: () => server.close() };
}
