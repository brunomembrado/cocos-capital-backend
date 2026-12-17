import { WebSocketServer } from "ws";
import type { Tickets } from "../application/ports";
import type { StreamStore } from "../application/stream";
import { redeem, snapshot, channel } from "../application/stream";
import { EventEmitter } from "node:events";
export function localStream(
  server: WebSocketServer,
  changes: EventEmitter,
  reads: StreamStore & Pick<Tickets, "consume">,
) {
  server.on("connection", async (ws, req) => {
    try {
      const url = new URL(req.url!, "http://localhost");
      const { userid, version } = await redeem(
        reads,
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
