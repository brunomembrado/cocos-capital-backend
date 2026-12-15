import WebSocket from "ws";
const {
  READ = "http://localhost:3301",
  WS = "ws://localhost:3301/ws",
  VERSION = "v1",
  TOKEN,
} = process.env;
async function connect() {
  const r = await fetch(READ + "/api/" + VERSION + "/tickets", {
    method: "POST",
    headers: TOKEN ? { Authorization: "Bearer " + TOKEN } : {},
  });
  if (!r.ok) throw Error("Ticket failed " + r.status);
  const { token } = await r.json();
  const url = new URL(WS);
  url.searchParams.set("ticket", token);
  url.searchParams.set("channel", process.argv[2] || "portfolio");
  const socket = new WebSocket(url);
  socket.on("message", (buf) => console.log(buf.toString()));
  socket.on("error", () => console.error("Stream closed"));
  socket.on("close", () => setTimeout(connect, 2000));
}
await connect();
