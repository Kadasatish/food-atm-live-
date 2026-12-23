import http from "http";
import express from "express";
import admin from "firebase-admin";
import { WebSocketServer, WebSocket } from "ws";

const app = express();
app.use(express.json({ limit: "64kb" }));

// CORS for PWA requests to Render relay
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Initialize Firebase Admin SDK from Render env var
let messaging = null;
if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
      });
    }
    messaging = admin.messaging();
    console.log("Firebase Admin initialized");
  } catch (err) {
    console.error("Failed to init Firebase Admin:", err.message);
  }
} else {
  console.warn("FIREBASE_SERVICE_ACCOUNT not set; push alerts disabled");
}

const fcmTokens = new Set();
let lastAlertAt = 0;
const ALERT_COOLDOWN_MS = 15000;

async function sendPirPush(source = "pir") {
  if (!messaging || fcmTokens.size === 0) return { sent: 0, skipped: true };

  const now = Date.now();
  if (now - lastAlertAt < ALERT_COOLDOWN_MS) {
    return { sent: 0, cooldown: true };
  }
  lastAlertAt = now;

  const tokens = Array.from(fcmTokens);
  const response = await messaging.sendEachForMulticast({
    tokens,
    notification: {
      title: "Food ATM Motion Alert",
      body: "PIR sensor detected movement near Food ATM.",
    },
    data: {
      type: "pir_alert",
      source,
      timestamp: String(now),
    },
    webpush: {
      headers: { Urgency: "high" },
      notification: {
        icon: "/icon-192.png",
        requireInteraction: true,
      },
    },
  });

  response.responses.forEach((r, idx) => {
    if (!r.success) {
      const code = r.error?.code || "";
      if (
        code === "messaging/registration-token-not-registered" ||
        code === "messaging/invalid-registration-token"
      ) {
        fcmTokens.delete(tokens[idx]);
      }
    }
  });

  return {
    sent: response.successCount,
    failed: response.failureCount,
    tokensRemaining: fcmTokens.size,
  };
}

let latestFrame = null;

app.get("/health", (req, res) => {
  res.status(200).send("ok");
});

app.post("/register-token", (req, res) => {
  const token = req.body?.token;
  if (!token || typeof token !== "string") {
    return res.status(400).json({ ok: false, error: "token required" });
  }
  fcmTokens.add(token.trim());
  res.json({ ok: true, count: fcmTokens.size });
});

app.post("/pir-alert", async (req, res) => {
  try {
    const result = await sendPirPush(req.body?.source || "http");
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error("PIR push error:", err);
    res.status(500).json({ ok: false, error: err.message });
  }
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

function sendToRole(targetRole, payload, isBinary = true, excludeWs = null) {
  for (const [ws, meta] of clients.entries()) {
    if (ws === excludeWs || ws.readyState !== WebSocket.OPEN) continue;
    if (meta.role === targetRole) {
      ws.send(payload, { binary: isBinary });
    }
  }
}

function broadcastFrame(frameBuf) {
  // Keep 0x01 prefix for viewers (and fallback raw if needed)
  const tagged = Buffer.concat([Buffer.from([0x01]), Buffer.from(frameBuf)]);
  sendToRole("viewer", tagged, true);
}

function relayAudio(senderWs, data, isBinary) {
  const senderRole = clients.get(senderWs)?.role;
  if (senderRole === "cam") {
    sendToRole("viewer", data, isBinary, senderWs);
  } else if (senderRole === "viewer") {
    sendToRole("cam", data, isBinary, senderWs);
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
            const tagged = Buffer.concat([Buffer.from([0x01]), Buffer.from(latestFrame)]);
            ws.send(tagged, { binary: true });
          }
        } else if (msg.type === "audio_meta") {
          relayAudio(ws, data.toString(), false);
        } else if (
          (msg.type === "pir_alert" || msg.type === "motion") &&
          clients.get(ws)?.role === "cam"
        ) {
          sendPirPush("ws").catch((err) => console.error("WS PIR push error:", err));
        }
      } catch {}
      return;
    }

    const role = clients.get(ws)?.role;
    const buf = Buffer.from(data);
    if (buf.length < 2) return;

    if (role === "cam") {
      const channel = buf[0];
      const payload = buf.subarray(1);
      if (channel === 0x01) {
        latestFrame = payload;
        // Forward 0x01 + JPEG to viewers
        sendToRole("viewer", buf, true, ws);
      } else if (channel === 0x03 || channel === 0x02) {
        // Forward mic PCM (keep 0x03 tag for viewer)
        const out = channel === 0x03 ? buf : Buffer.concat([Buffer.from([0x03]), payload]);
        sendToRole("viewer", out, true, ws);
      }
    } else if (role === "viewer") {
      // Ensure 0x02 prefix for ESP32 speaker
      const out = buf[0] === 0x02 ? buf : Buffer.concat([Buffer.from([0x02]), buf]);
      sendToRole("cam", out, true, ws);
    }
  });

  ws.on("close", () => {
    clients.delete(ws);
  });
});

const port = process.env.PORT || 3000;
server.listen(port, () => console.log(`relay running on ${port}`));
