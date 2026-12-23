const RELAY_BASE = "https://food-atm-relay.onrender.com";
const WS_URL = "wss://food-atm-relay.onrender.com/ws";
const STREAM_URL = `${RELAY_BASE}/stream.mjpg`;

const FCM_VAPID_KEY = "BJhznAWtCAznQ6HZK0uQzgeyY5t0XuRioi6BgMPH2Nhbfq7mdOSAeZRJv-usaPSz1m3R60ykhnV66HQeABFm0TUM";
const FCM_CONFIG = {
  apiKey: "AIzaSyB9qbQ-ZUwL3srfHVtRElXRxD-ArJxayug",
  authDomain: "food-atm-live.firebaseapp.com",
  databaseURL: "https://food-atm-live-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "food-atm-live",
  storageBucket: "food-atm-live.firebasestorage.app",
  messagingSenderId: "92978135241",
  appId: "1:92978135241:web:bd68185191e9a6af35cd18"
};

const streamImg = document.getElementById("remoteVideo");
const statusEl = document.getElementById("status");
const startBtn = document.getElementById("startBtn");
const hangupBtn = document.getElementById("hangupBtn");

let micBtn = document.getElementById("micBtn");
if (!micBtn && hangupBtn?.parentElement) {
  micBtn = document.createElement("button");
  micBtn.id = "micBtn";
  micBtn.type = "button";
  micBtn.textContent = "Mic: Off";
  hangupBtn.parentElement.insertBefore(micBtn, hangupBtn);
}

let isConnected = false;
let retryTimer = null;
let ws = null;
let currentFrameUrl = null;
let fallbackActive = false;

// Mic audio state
let micEnabled = false;
let audioCtx = null;
let micStream = null;
let micSource = null;
let micProcessor = null;

function setStatus(text, isLive = false) {
  if (statusEl) {
    statusEl.textContent = text;
    statusEl.classList.toggle("live", isLive);
  }
}

function setMicLabel() {
  if (micBtn) micBtn.textContent = micEnabled ? "Mic: On" : "Mic: Off";
}

function showFallbackMjpeg() {
  if (!isConnected || fallbackActive) return;
  fallbackActive = true;
  setStatus("Fallback MJPEG...", true);
  streamImg.src = `\( {STREAM_URL}?t= \){Date.now()}`;
}

function handleFrameBlob(blob) {
  fallbackActive = false;
  const nextUrl = URL.createObjectURL(blob);
  streamImg.onload = () => {
    if (currentFrameUrl) URL.revokeObjectURL(currentFrameUrl);
    currentFrameUrl = nextUrl;
  };
  streamImg.src = nextUrl;
  setStatus("Live (WS)", true);
}

function connectStream() {
  clearTimeout(retryTimer);
  isConnected = true;
  fallbackActive = false;
  setStatus("Connecting...", false);

  if (ws) {
    try { ws.close(); } catch {}
    ws = null;
  }

  ws = new WebSocket(WS_URL);
  ws.binaryType = "arraybuffer";

  ws.onopen = () => {
    if (!isConnected) return;
    ws.send(JSON.stringify({ type: "hello", role: "viewer" }));
    setStatus("Connected (WS)", true);
  };

  ws.onmessage = (event) => {
    if (!isConnected) return;
    if (typeof event.data === "string") return;

    const bytes = new Uint8Array(event.data);
    // JPEG SOI marker: FF D8
    if (bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      handleFrameBlob(new Blob([bytes], { type: "image/jpeg" }));
    }
  };

  ws.onerror = () => {
    if (!isConnected) return;
    showFallbackMjpeg();
  };

  ws.onclose = () => {
    if (!isConnected) return;
    showFallbackMjpeg();
    setStatus("Reconnecting...", false);
    retryTimer = setTimeout(() => {
      if (isConnected) connectStream();
    }, 2000);
  };
}

function floatTo16BitPCM(float32Array) {
  const out = new Int16Array(float32Array.length);
  for (let i = 0; i < float32Array.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Array[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function downsampleBuffer(buffer, inSampleRate, outSampleRate) {
  if (outSampleRate === inSampleRate) return buffer;
  const ratio = inSampleRate / outSampleRate;
  const newLength = Math.round(buffer.length / ratio);
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = count ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

async function startMic() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("Mic unsupported", isConnected);
    return;
  }

  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
    video: false,
  });

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  audioCtx = new AudioCtx();
  micSource = audioCtx.createMediaStreamSource(micStream);
  micProcessor = audioCtx.createScriptProcessor(4096, 1, 1);

  micProcessor.onaudioprocess = (e) => {
    if (!micEnabled || !ws || ws.readyState !== WebSocket.OPEN) return;
    const input = e.inputBuffer.getChannelData(0);
    const pcm16k = downsampleBuffer(input, audioCtx.sampleRate, 16000);
    const pcm16 = floatTo16BitPCM(pcm16k);
    ws.send(pcm16.buffer);
  };

  micSource.connect(micProcessor);
  micProcessor.connect(audioCtx.destination);
  micEnabled = true;
  setMicLabel();
}

function stopMic() {
  micEnabled = false;
  setMicLabel();
  try { micProcessor?.disconnect(); } catch {}
  try { micSource?.disconnect(); } catch {}
  try { micStream?.getTracks().forEach((t) => t.stop()); } catch {}
  try { audioCtx?.close(); } catch {}
  micProcessor = null;
  micSource = null;
  micStream = null;
  audioCtx = null;
}

async function toggleMic() {
  if (micEnabled) {
    stopMic();
    return;
  }
  try {
    await startMic();
  } catch {
    stopMic();
    setStatus("Mic blocked", isConnected);
  }
}

function disconnectStream() {
  clearTimeout(retryTimer);
  isConnected = false;
  fallbackActive = false;
  stopMic();

  if (ws) {
    try { ws.close(); } catch {}
    ws = null;
  }

  if (currentFrameUrl) {
    URL.revokeObjectURL(currentFrameUrl);
    currentFrameUrl = null;
  }

  streamImg.removeAttribute("src");
  setStatus("Disconnected", false);
}

async function registerPushToken() {
  try {
    if (!("Notification" in window) || !("serviceWorker" in navigator)) {
      console.warn("Push not supported");
      return;
    }
    if (!window.firebase?.messaging) {
      console.warn("Firebase messaging not loaded");
      return;
    }

    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      console.warn("Notification permission denied");
      setStatus("Push: Permission denied", isConnected);
      return;
    }

    if (!firebase.apps.length) {
      firebase.initializeApp(FCM_CONFIG);
    }

    const swReg = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
    await navigator.serviceWorker.ready; // critical: wait until SW is active

    const messaging = firebase.messaging();
    const token = await messaging.getToken({
      vapidKey: FCM_VAPID_KEY,
      serviceWorkerRegistration: swReg
    });

    if (!token) {
      console.error("getToken returned empty");
      setStatus("Push: No token", isConnected);
      return;
    }

    console.log("FCM Token obtained");

    const res = await fetch(`${RELAY_BASE}/register-token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token })
    });

    if (!res.ok) {
      console.error("register-token failed:", res.status);
      setStatus(`Push: Register failed (${res.status})`, isConnected);
      return;
    }

    console.log("register-token status:", res.status);
    setStatus("Push: Registered", isConnected);
    } catch (err) {
    console.error("registerPushToken error:", err);
    const msg = err?.code || err?.message || String(err);
    setStatus(`Push Err: ${msg.slice(0, 32)}`, isConnected);
  }
}
  

startBtn?.addEventListener("click", connectStream);
hangupBtn?.addEventListener("click", disconnectStream);
micBtn?.addEventListener("click", toggleMic);

connectStream();
registerPushToken();
