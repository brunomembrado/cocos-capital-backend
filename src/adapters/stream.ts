import { WebSocketServer } from "ws";
import { Reads, Database } from "../application/reads";
import { redeem, snapshot, channel } from "../application/stream";
import { EventEmitter } from "node:events";
export function localStream(
  server: WebSocketServer,
  changes: EventEmitter,
  db: Database,
  reads: Reads,
) {
  server.on("connection", async (ws, req) => {
    try {
      const url = new URL(req.url!, "http://localhost");
      const { userid, version } = await redeem(
        db,
        url.searchParams.get("ticket")!,
      );
      const topic = channel.parse(url.searchParams.get("channel"));
      const push = async () => {
        try {
          ws.send(await snapshot(reads, userid, version, topic));
        } catch {
          ws.close(1011);
        }
      };
      const key = topic.startsWith("quote:") ? topic : userid + ":" + version;
      if (ws.readyState !== 1) return;
      const timer = setTimeout(() => ws.close(), 600000);
      changes.on(key, push);
      ws.once("close", () => {
        clearTimeout(timer);
        changes.off(key, push);
      });
      await push();
    } catch {
      ws.close(1008);
    }
  });
}
