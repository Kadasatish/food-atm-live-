import express from "express";

const app = express();
let latestFrame = null;

app.get("/health", (req, res) => {
  res.status(200).send("ok");
});

app.post("/upload", express.raw({ type: "image/jpeg", limit: "2mb" }), (req, res) => {
  if (!req.body || !req.body.length) return res.status(400).send("empty");
  latestFrame = req.body;
  res.sendStatus(200);
});

app.get("/stream.mjpg", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "multipart/x-mixed-replace; boundary=frame",
    "Cache-Control": "no-cache",
    "Access-Control-Allow-Origin": "*"
  });

  const timer = setInterval(() => {
    if (!latestFrame) return;
    res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${latestFrame.length}\r\n\r\n`);
    res.write(latestFrame);
    res.write("\r\n");
  }, 250);

  req.on("close", () => clearInterval(timer));
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Relay running on ${port}`));
