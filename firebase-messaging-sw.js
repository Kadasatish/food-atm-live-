importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "YOUR_API_KEY",
  authDomain: "food-atm-live.firebaseapp.com",
  projectId: "food-atm-live",
  storageBucket: "food-atm-live.appspot.com",
  messagingSenderId: "92970135241",
  appId: "YOUR_APP_ID"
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
