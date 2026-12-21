const STREAM_URL = "https://food-atm-relay.onrender.com/stream.mjpg";

const streamImg = document.getElementById("remoteVideo");
const statusEl = document.getElementById("status");
const startBtn = document.getElementById("startBtn");
const hangupBtn = document.getElementById("hangupBtn");

let isConnected = false;
let retryTimer = null;

function setStatus(text, isLive = false) {
  if (statusEl) {
    statusEl.textContent = text;
    statusEl.classList.toggle("live", isLive);
  }
}

function connectStream() {
  clearTimeout(retryTimer);
  isConnected = true;
  setStatus("Connecting...", false);
  streamImg.src = `${STREAM_URL}?t=${Date.now()}`;
}

function disconnectStream() {
  clearTimeout(retryTimer);
  isConnected = false;
  streamImg.removeAttribute("src");
  setStatus("Disconnected", false);
}

streamImg.addEventListener("load", () => {
  if (isConnected) setStatus("Live", true);
});

streamImg.addEventListener("error", () => {
  if (!isConnected) return;
  setStatus("Reconnecting...", false);
  retryTimer = setTimeout(() => {
    if (isConnected) {
      streamImg.src = `${STREAM_URL}?t=${Date.now()}`;
    }
  }, 2000);
});

startBtn?.addEventListener("click", connectStream);
hangupBtn?.addEventListener("click", disconnectStream);

connectStream();
