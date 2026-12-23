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
const listenBtn = document.getElementById("listenBtn");
const pttBtn = document.getElementById("pttBtn");

let isConnected = false;
let retryTimer = null;
let ws = null;
let currentFrameUrl = null;
let fallbackActive = false;

// Speaker playback state (0x03 16kHz 16-bit mono PCM)
let listenEnabled = false;
let playCtx = null;
let nextPlayTime = 0;

// Mic PTT state (0x02 16kHz 16-bit mono PCM)
let pttActive = false;
let micCtx = null;
let micStream = null;
let micSource = null;
let micProcessor = null;
let micStarting = false;

function setStatus(text, isLive = false) {
  if (statusEl) {
    statusEl.textContent = text;
    statusEl.classList.toggle("live", isLive);
  }
}

function updateAudioButtons() {
  if (listenBtn) {
    listenBtn.textContent = listenEnabled ? "Listening: On" : "Listen Audio";
    listenBtn.classList.toggle("active", listenEnabled);
  }
  if (pttBtn) {
    pttBtn.textContent = pttActive ? "Talking..." : "Hold to Talk";
    pttBtn.classList.toggle("active", pttActive);
  }
}

function showFallbackMjpeg() {
  if (!isConnected || fallbackActive) return;
  fallbackActive = true;
  setStatus("Fallback MJPEG...", true);
  streamImg.src = `${STREAM_URL}?t=${Date.now()}`;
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

async function ensurePlayAudioContext() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!playCtx) {
    playCtx = new AudioCtx();
    nextPlayTime = playCtx.currentTime;
  }
  if (playCtx.state === "suspended") {
    await playCtx.resume();
  }
}

function playIncomingPcm16k(pcmBytes) {
  if (!listenEnabled || !playCtx || pcmBytes.byteLength < 2) return;

  const sampleCount = Math.floor(pcmBytes.byteLength / 2);
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2);
  const float32 = new Float32Array(sampleCount);

  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }

  const audioBuffer = playCtx.createBuffer(1, sampleCount, 16000);
  audioBuffer.copyToChannel(float32, 0);

  const src = playCtx.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(playCtx.destination);

  const now = playCtx.currentTime;
  if (nextPlayTime < now + 0.02) {
    nextPlayTime = now + 0.06; // small jitter buffer
  }
  src.start(nextPlayTime);
  nextPlayTime += audioBuffer.duration;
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
    if (!isConnected || typeof event.data === "string") return;

    const bytes = new Uint8Array(event.data);
    if (bytes.length < 2) return;

    const tag = bytes[0];
    if (tag === 0x01) {
      handleFrameBlob(new Blob([bytes.subarray(1)], { type: "image/jpeg" }));
    } else if (tag === 0x03) {
      playIncomingPcm16k(bytes.subarray(1));
    } else if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      // Backward compatibility if raw JPEG arrives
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

async function startPtt() {
  if (pttActive || micStarting) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("Mic unsupported", isConnected);
    return;
  }

  micStarting = true;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      video: false,
    });

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    micCtx = new AudioCtx();
    micSource = micCtx.createMediaStreamSource(micStream);
    micProcessor = micCtx.createScriptProcessor(4096, 1, 1);

    // Silent gain so we don't echo mic locally
    const silentGain = micCtx.createGain();
    silentGain.gain.value = 0;

    micProcessor.onaudioprocess = (e) => {
      if (!pttActive || !ws || ws.readyState !== WebSocket.OPEN) return;
      const input = e.inputBuffer.getChannelData(0);
      const pcm16k = downsampleBuffer(input, micCtx.sampleRate, 16000);
      const pcm16 = floatTo16BitPCM(pcm16k);
      const pcmBytes = new Uint8Array(pcm16.buffer);

      const packet = new Uint8Array(1 + pcmBytes.length);
      packet[0] = 0x02;
      packet.set(pcmBytes, 1);
      ws.send(packet.buffer);
    };

    micSource.connect(micProcessor);
    micProcessor.connect(silentGain);
    silentGain.connect(micCtx.destination);

    pttActive = true;
    updateAudioButtons();
  } catch {
    stopPtt();
    setStatus("Mic blocked", isConnected);
  } finally {
    micStarting = false;
  }
}

function stopPtt() {
  pttActive = false;
  updateAudioButtons();
  try { micProcessor?.disconnect(); } catch {}
  try { micSource?.disconnect(); } catch {}
  try { micStream?.getTracks().forEach((t) => t.stop()); } catch {}
  try { micCtx?.close(); } catch {}
  micProcessor = null;
  micSource = null;
  micStream = null;
  micCtx = null;
}

async function toggleListen() {
  if (listenEnabled) {
    listenEnabled = false;
    updateAudioButtons();
    return;
  }
  try {
    await ensurePlayAudioContext();
    listenEnabled = true;
    updateAudioButtons();
  } catch {
    listenEnabled = false;
    updateAudioButtons();
    setStatus("Audio blocked", isConnected);
  }
}

function disconnectStream() {
  clearTimeout(retryTimer);
  isConnected = false;
  fallbackActive = false;
  stopPtt();
  listenEnabled = false;
  updateAudioButtons();

  if (ws) {
    try { ws.close(); } catch {}
    ws = null;
  }

  if (playCtx) {
    try { playCtx.close(); } catch {}
    playCtx = null;
    nextPlayTime = 0;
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
    await navigator.serviceWorker.ready;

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

    const res = await fetch(`${RELAY_BASE}/register-token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token })
    });

    if (!res.ok) {
      setStatus(`Push: Register failed (${res.status})`, isConnected);
      return;
    }

    setStatus("Push: Registered", isConnected);
  } catch (err) {
    const msg = err?.code || err?.message || String(err);
    setStatus(`Push Err: ${msg.slice(0, 32)}`, isConnected);
  }
}

startBtn?.addEventListener("click", connectStream);
hangupBtn?.addEventListener("click", disconnectStream);
listenBtn?.addEventListener("click", toggleListen);

pttBtn?.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  startPtt();
});
pttBtn?.addEventListener("pointerup", stopPtt);
pttBtn?.addEventListener("pointercancel", stopPtt);
pttBtn?.addEventListener("pointerleave", () => {
  if (pttActive) stopPtt();
});

updateAudioButtons();
connectStream();
registerPushToken();
