import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import { getDatabase, ref, set, onValue, push, remove } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyB9qbQ-ZUwL3srfHVtRElXRxD-ArJxayug",
  authDomain: "food-atm-live.firebaseapp.com",
  databaseURL: "https://food-atm-live-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "food-atm-live",
  storageBucket: "food-atm-live.firebasestorage.app",
  messagingSenderId: "92978135241",
  appId: "1:92978135241:web:bd68185191e9a6af35cd18"
};

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);

const statusEl = document.getElementById("status");
const remoteVideo = document.getElementById("remoteVideo");
const startBtn = document.getElementById("startBtn");
const hangupBtn = document.getElementById("hangupBtn");

const pc = new RTCPeerConnection({
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
});

pc.ontrack = (event) => {
  remoteVideo.srcObject = event.streams[0];
  statusEl.textContent = "Live Connected";
  statusEl.classList.add("live");
};

pc.onicecandidate = (event) => {
  if (event.candidate) {
    push(ref(db, "food-atm/viewerCandidates"), event.candidate.toJSON());
  }
};

startBtn.onclick = async () => {
  statusEl.textContent = "Waiting for Offer...";
  onValue(ref(db, "food-atm/offer"), async (snap) => {
    const offer = snap.val();
    if (offer && !pc.currentRemoteDescription) {
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await set(ref(db, "food-atm/answer"), { type: answer.type, sdp: answer.sdp });
      statusEl.textContent = "Connecting...";
    }
  });

  onValue(ref(db, "food-atm/camCandidates"), (snap) => {
    snap.forEach((child) => {
      const c = child.val();
      if (c) pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
    });
  });
};

hangupBtn.onclick = async () => {
  await remove(ref(db, "food-atm"));
  pc.close();
  statusEl.textContent = "Disconnected";
  statusEl.classList.remove("live");
};
