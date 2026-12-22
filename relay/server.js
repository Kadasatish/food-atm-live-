import http from "http";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";

const app = express();
let latestFrame = null;

app.get("/health", (req, res) => {
  res.status(200).send("ok");
});

// Backward-compatible HTTP upload
app.post("/upload", express.raw({ type: "image/jpeg", limit: "2mb" }), (req, res) => {
  if (!req.body || !req.body.length) return res.status(400).send("empty");
  latestFrame = req.body;
  broadcastFrame(latestFrame);
  res.sendStatus(200);
});

// Backward-compatible MJPEG stream
app.get("/stream.mjpg", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "multipart/x-mixed-replace; boundary=frame",
    "Cache-Control": "no-cache",
    "Access-Control-Allow-Origin": "*",
  });

  let lastSent = null;
  const timer = setInterval(() => {
    if (!latestFrame || latestFrame === lastSent) return;
    lastSent = latestFrame;
    res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${latestFrame.length}\r\n\r\n`);
    res.write(latestFrame);
    res.write("\r\n");
  }, 80);

  req.on("close", () => clearInterval(timer));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

const clients = new Map(); // ws -> { role: "cam" | "viewer" | "unknown" }

function broadcastFrame(frameBuf) {
  for (const [ws, meta] of clients.entries()) {
    if (meta.role === "viewer" && ws.readyState === WebSocket.OPEN) {
      ws.send(frameBuf, { binary: true });
    }
  }
}

function relayAudio(senderWs, data, isBinary) {
  const senderRole = clients.get(senderWs)?.role;
  for (const [ws, meta] of clients.entries()) {
    if (ws === senderWs || ws.readyState !== WebSocket.OPEN) continue;
    if (senderRole === "cam" && meta.role === "viewer") {
      ws.send(data, { binary: isBinary });
    } else if (senderRole === "viewer" && meta.role === "cam") {
      ws.send(data, { binary: isBinary });
    }
  }
}

wss.on("connection", (ws) => {
  clients.set(ws, { role: "unknown" });

  ws.on("message", (data, isBinary) => {
    if (!isBinary) {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === "hello" && (msg.role === "cam" || msg.role === "viewer")) {
          clients.set(ws, { role: msg.role });
          if (msg.role === "viewer" && latestFrame) {
            ws.send(latestFrame, { binary: true });
          }
        } else if (msg.type === "audio_meta") {
          relayAudio(ws, data.toString(), false);
        }
      } catch {}
      return;
    }

    const role = clients.get(ws)?.role;
    if (role === "cam") {
      // Prefix convention: first byte 0x01 = jpeg frame, 0x02 = pcm audio
      const buf = Buffer.from(data);
      if (buf.length < 2) return;
      const channel = buf[0];
      const payload = buf.subarray(1);
      if (channel === 0x01) {
        latestFrame = payload;
        broadcastFrame(payload);
      } else if (channel === 0x02) {
        relayAudio(ws, payload, true);
      }
    } else if (role === "viewer") {
      // Viewer sends raw PCM audio to ESP32 speaker
      relayAudio(ws, Buffer.from(data), true);
    }
  });

  ws.on("close", () => {
    clients.delete(ws);
  });
});

const port = process.env.PORT || 3000;
server.listen(port, () => console.log(`relay running on ${port}`));

