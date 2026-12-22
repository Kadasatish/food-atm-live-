importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyB9qbQ-ZUwL3srfHVtRElXRxD-ArJxayug",
  authDomain: "food-atm-live.firebaseapp.com",
  databaseURL: "https://food-atm-live-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "food-atm-live",
  storageBucket: "food-atm-live.firebasestorage.app",
  messagingSenderId: "92978135241",
  appId: "1:92978135241:web:bd68185191e9a6af35cd18"
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title || "Food ATM Alert";
  const body = payload.notification?.body || "Customer detected near Food ATM.";
  self.registration.showNotification(title, {
    body,
    data: payload.data || {}
  });
});
